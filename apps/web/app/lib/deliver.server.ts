// The last step of sending, shared by the write page and by assistant (MCP) sends
// confirmed from an emailed link: pick each office's topic, attach the campaign,
// deliver, and follow the campaign if asked.
import { waitUntil } from "cloudflare:workers";
import { officeFields } from "./office-fields";
import { personalization } from "./letter";
import { sha256Hex } from "./crypto.server";
import { ORGANIZER_UPDATES } from "./constants";
import type { Legislator, MessageSender } from "@dio/core";
import type { VerifiedAddress } from "./address.server";
import { env } from "./config.server";
import { currentVersion, followCampaign, getCampaignBySlug, isJoinable } from "./campaigns.server";
import { formsFor, greetingFor, recipientName, type FormLookup } from "./flow.server";
import { countyChoice, relayConfig, topicOptions, type RelayConfig } from "./potc.server";
import { logSendError, sendMessages, type CampaignRef, type SendOutcome } from "./send.server";
import { chooseTopic, suggestTopics, topicAfterMissing } from "./topics.server";

/**
 * Reads an office's form again and picks its topic option for the message. Throws a
 * retryable error when the form can't be read now, so the send waits in the queue.
 */
export async function pickTopicFromForm(bioguideId: string, text: string, relay?: RelayConfig, fetchImpl?: typeof fetch): Promise<string | undefined> {
  return topicAfterMissing(await formsFor([bioguideId], relay, fetchImpl), bioguideId, text);
}

export async function loadCampaign(slug: string | null | undefined) {
  if (!slug) return null;
  const c = await getCampaignBySlug(env.DB, slug);
  if (!c || !isJoinable(c)) return null;
  const v = await currentVersion(env.DB, c);
  if (!v) return null;
  return { campaign: c, version: v };
}

/** Whether a campaign's recipients setting includes this legislator. */
export function campaignAllows(joined: JoinedCampaign | null, l: Legislator): boolean {
  if (!joined) return true;
  const r = joined.campaign.recipients;
  return r === "all" || (r === "senate" ? l.chamber === "senate" : l.chamber === "house");
}

export type JoinedCampaign = NonNullable<Awaited<ReturnType<typeof loadCampaign>>>;

// Minor edits keep the version id. Bind a review to the actual template as well.
export function templateHash({ version }: JoinedCampaign) {
  return sha256Hex(JSON.stringify([version.subject, version.letter_text]));
}

export function officeFor(l: Legislator, joined: JoinedCampaign | null) {
  return { bioguideId: l.bioguideId, name: recipientName(l), greeting: greetingFor(l), fields: joined ? officeFields(l) : undefined };
}

export interface DeliverInput {
  address: VerifiedAddress;
  picked: Legislator[];
  sender: MessageSender;
  subject: string;
  message: string;
  joined: JoinedCampaign | null;
  /** The form lookup the caller already did for these offices, so a send doesn't wait for a second one. */
  lookup?: FormLookup;
  /** Topic option values the person chose, by bioguide id; empty means "suggest one". */
  chosenTopics?: Record<string, string>;
  userId: string | null;
  wantsPublic?: boolean;
  followUpdates?: boolean;
  endpoint: string;
  ipHash: string | null;
}

export async function deliver(i: DeliverInput): Promise<SendOutcome[]> {
  const ids = i.picked.map((l) => l.bioguideId);
  const covered = i.lookup && ids.every((id) => i.lookup!.forms.some((f) => f.bioguideId === id));
  const { forms, failed } = covered ? i.lookup! : await formsFor(ids);
  const areas = (await env.DB.prepare("SELECT id, name FROM issues WHERE kind = 'policy_area'").all<{ id: string; name: string }>()).results;
  const campaignArea = i.joined?.campaign.issue_id ? areas.find((a) => a.id === i.joined!.campaign.issue_id)?.name : undefined;
  const suggestion = await suggestTopics(
    { baseUrl: env.OPENROUTER_BASE_URL, apiKey: env.OPENROUTER_API_KEY, model: env.OPENROUTER_MODEL },
    `${campaignArea ? `${campaignArea}\n` : ""}${i.subject}\n\n${i.message}`,
    forms.map((f) => ({ bioguideId: f.bioguideId, options: topicOptions(f) })),
    areas.map((a) => a.name),
  );
  const issueId = i.joined?.campaign.issue_id ?? areas.find((a) => a.name === suggestion.policyArea)?.id ?? null;

  const campaignRef: CampaignRef | null = i.joined
    ? {
        campaignId: i.joined.campaign.id,
        personalization: personalization(i.joined.version, i.message, i.subject, i.sender),
        letterVersionId: i.joined.version.id,
        cwcCampaignUuid: i.joined.version.cwc_campaign_uuid,
        tag: `democracy.io-c-${i.joined.campaign.slug}`.slice(0, 64),
        orgName: i.joined.campaign.organization_name ?? undefined,
        orgUrl: i.joined.campaign.organization_url ?? undefined,
      }
    : null;

  const isPublic = Boolean(i.joined?.campaign.show_public_letters) && Boolean(i.wantsPublic);
  const sending = sendMessages(
    {
      address: i.address,
      sender: { ...i.sender, county: countyChoice(forms, i.sender.county ?? i.address.county) },
      subject: i.subject,
      message: i.message,
      recipients: i.picked.map((l) => {
        const topic = chooseTopic({
          chosen: i.chosenTopics?.[l.bioguideId],
          options: topicOptions(forms.find((f) => f.bioguideId === l.bioguideId)!),
          suggested: suggestion.perOffice[l.bioguideId],
          formUnread: failed.includes(l.bioguideId),
        });
        return { ...officeFor(l, i.joined), recipientName: recipientName(l), chamber: l.chamber, topic };
      }),
      campaign: campaignRef,
      userId: i.userId,
      issueId,
      isPublic,
      publicSignature: isPublic ? `${i.sender.firstName}, ${i.address.components.stateName ?? i.address.state}` : null,
      endpoint: i.endpoint,
      requestIpHash: i.ipHash,
    },
    {
      db: env.DB,
      relay: relayConfig(env),
      queue: env.DELIVERY_QUEUE as never,
      // Phantom said the office needs a topic we didn't send (its form couldn't be read
      // when we picked topics): read it again and pick one from the message.
      topicFor: pickTopicFromForm,
      // A letter the office's form rejects is kept and sent again once the form works.
      hold: env.SESSION_SECRET ? { secret: env.SESSION_SECRET } : undefined,
      guard: env.SESSION_SECRET ? { secret: env.SESSION_SECRET } : undefined,
      defaultCampaignTag: env.CAMPAIGN_TAG ?? "democracy.io",
    },
  );

  // Give a disconnected browser's send time to record its outcome so a retry can find it.
  waitUntil(sending.catch(() => undefined));
  const outcomes = await sending;

  if (ORGANIZER_UPDATES && i.joined && i.joined.campaign.ask_for_updates && i.followUpdates) {
    try {
      await followCampaign(env.DB, i.joined.campaign.id, i.sender.email);
    } catch (err) {
      logSendError("Could not follow campaign", ids.join(","), err);
    }
  }
  return outcomes;
}
