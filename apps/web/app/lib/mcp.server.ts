// Democracy.io's remote MCP server: assistants can look up legislators, read
// campaigns and topics, and prepare a message. They can never send one: the
// person gets an email and has to open it and press Send themselves.
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { legislatorPath, noFormOffice, noFormReasonText, stateByCode, type Legislator } from "@dio/core";
import { AddressError } from "./address.server";
import { browseCampaigns, campaignCount } from "./campaigns.server";
import { formatEnd } from "./campaign-end";
import { env, siteUrl } from "./config.server";
import { emailKey, createPendingSend, PENDING_TTL_HOURS } from "./pending-sends.server";
import { officeFor, templateHash, campaignAllows, loadCampaign } from "./deliver.server";
import { placeLine } from "./letter";
import { currentAddress, districtLabel, formsFor, legislatorsFor, lookupAddress, readMcpAddress, recipientName, signMcpAddress } from "./flow.server";
import { getLegislatorData } from "./legislators.server";
import { officeErrors } from "./potc.server";
import { hit } from "./rate-limit.server";
import { MAX_MESSAGE, MAX_SUBJECT, formatPhone, validateSend } from "./send.server";
import { sendEmail, simpleHtml } from "./email.server";
import { trendingTopics } from "./trending.server";
import { getIssueBySlug } from "./issues.server";

export const MCP_LIMITS = {
  requestsPerIpHour: 300,
  lookupsPerIpHour: 30,
  preparesPerIpHour: 20,
  preparesPerEmailHour: 3,
  preparesPerEmailDay: 10,
};

export interface McpContext {
  ipHash: string | null;
  clientName: string | null;
}

type ToolResult = { content: Array<{ type: "text"; text: string }>; structuredContent?: Record<string, unknown>; isError?: boolean };

function ok(text: string, data?: Record<string, unknown>): ToolResult {
  return { content: [{ type: "text", text }], ...(data ? { structuredContent: data } : {}) };
}

function fail(text: string): ToolResult {
  return { content: [{ type: "text", text }], isError: true };
}

/** How the person can reach an office that Democracy.io can't deliver to. */
function otherWay(l: Legislator): string {
  const listed = noFormOffice(l.bioguideId);
  const call = `call ${l.phone ?? "the office"}`;
  return listed?.reason === "unavailable" && listed.form_url ? `use the office's own form (${listed.form_url}) or ${call}` : call;
}

function describeLegislator(l: Legislator) {
  const noForm = noFormOffice(l.bioguideId);
  return {
    bioguide_id: l.bioguideId,
    name: recipientName(l),
    chamber: l.chamber,
    party: l.party ?? null,
    seat: districtLabel(l),
    phone: l.phone ?? null,
    website: l.website ?? null,
    page: siteUrl() + legislatorPath(l),
    ...(noForm
      ? {
          can_receive_messages: false,
          note: `${noFormReasonText(noForm.reason, recipientName(l), l.termEnd)} Democracy.io can't deliver to this office. ${
            noForm.reason === "unavailable" ? `The person can use the office's own form${noForm.form_url ? ` (${noForm.form_url})` : ""} or call.` : "Suggest calling the office instead."
          }`,
        }
      : {}),
  };
}

function maskEmail(e: string) {
  const [user, domain] = e.split("@");
  return `${user.slice(0, 1)}${"*".repeat(Math.max(2, user.length - 1))}@${domain}`;
}

const INSTRUCTIONS = [
  "Democracy.io delivers messages from US residents to their own senators and representative through each office's official contact form.",
  "Workflow: call find_legislators with the person's street address and ZIP, help them write the message in their own words, then call prepare_message.",
  "prepare_message never sends anything. Democracy.io emails the person a link; the message goes out only after they open it and press Send.",
  "Ask the person for their real name, email and address. Never invent or guess personal details, and only write to the person's own legislators.",
  "Encourage the person's own words and experience over generic text: offices give more weight to personal, specific messages.",
].join(" ");

export function buildMcpServer(ctx: McpContext): McpServer {
  const server = new McpServer({ name: "democracy.io", version: "1.0.0" }, { instructions: INSTRUCTIONS });

  server.registerTool(
    "find_legislators",
    {
      title: "Find legislators",
      description:
        "Find a person's two US senators and their representative from their home address. Returns an address_token for prepare_message (valid 6 hours). Alternatively pass only `state` (two-letter code) to list every member for a state, without a token.",
      inputSchema: z.object({
        street: z.string().max(200).optional().describe("Street address, e.g. '123 Main St Apt 4'"),
        city: z.string().max(100).optional(),
        zip: z.string().max(10).optional().describe("5-digit ZIP code"),
        state: z.string().length(2).optional().describe("Two-letter state code, to list a state's members instead"),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ street, city, zip, state }) => {
      if (!street && state) {
        const s = stateByCode(state.toUpperCase());
        if (!s) return fail("Unknown state code.");
        const { index } = await getLegislatorData();
        const members = index.inState(s.code).map(describeLegislator);
        return ok(JSON.stringify({ state: s.name, legislators: members }, null, 2), { state: s.name, legislators: members });
      }
      if (!street || !zip || !/^\d{5}(-\d{4})?$/.test(zip.trim())) {
        return fail("Give the person's street address and 5-digit ZIP code (or just `state` to list a state's members).");
      }
      if (ctx.ipHash && !(await hit(env.DB, `addr:${ctx.ipHash}`, { limit: MCP_LIMITS.lookupsPerIpHour, windowSeconds: 3600 })).ok) {
        return fail("Too many address lookups from this connection. Try again in an hour.");
      }
      let found;
      try {
        found = await lookupAddress({ street: street.trim(), city: city?.trim(), zip: zip.trim() });
      } catch (err) {
        return fail(err instanceof AddressError ? "The address service is unavailable right now. Try again in a minute." : "Address lookup failed.");
      }
      if (!found.length) return fail("That address wasn't found. Check the street number and ZIP, and include an apartment number if there is one.");
      const matches = await Promise.all(
        found.slice(0, 5).map(async (a) => ({
          address: a.address,
          district: a.houseUnknown ? "unknown: we couldn't check which House district this address is in, so the House member isn't listed. Trying again later may find them" : `${a.state}-${a.district}`,
          address_token: await signMcpAddress(a),
          legislators: (await legislatorsFor(a)).map(describeLegislator),
        })),
      );
      const note = matches.length > 1 ? "The address matched more than one place. Ask the person which one is theirs." : "";
      return ok(JSON.stringify({ note: note || undefined, matches }, null, 2), { matches });
    },
  );

  server.registerTool(
    "list_campaigns",
    {
      title: "List campaigns",
      description: "List active Democracy.io campaigns: letters others wrote that people can send to their own legislators. Optionally filter by topic slug (see list_topics).",
      inputSchema: z.object({ topic: z.string().max(80).optional(), limit: z.number().int().min(1).max(30).optional() }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ topic, limit }) => {
      let issueId: string | undefined;
      if (topic) {
        const issue = await getIssueBySlug(env.DB, topic);
        if (!issue) return fail("Unknown topic. Use list_topics to see topic slugs.");
        issueId = issue.id;
      }
      const rows = await browseCampaigns(env.DB, { issueId, limit: limit ?? 10 });
      const campaigns = rows.map((c) => ({ slug: c.slug, title: c.title, summary: c.summary, topic: c.topic, letters_sent: c.count, url: `${siteUrl()}/c/${c.slug}` }));
      return ok(campaigns.length ? JSON.stringify(campaigns, null, 2) : "No campaigns match.", { campaigns });
    },
  );

  server.registerTool(
    "get_campaign",
    {
      title: "Read a campaign",
      description: "Read a campaign's page and current letter. Use its slug with prepare_message to send the letter (as written, or with the person's own story added).",
      inputSchema: z.object({ slug: z.string().max(80) }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ slug }) => {
      const joined = await loadCampaign(slug);
      if (!joined) return fail("No open campaign with that slug.");
      const { campaign: c, version: v } = joined;
      const counts = await campaignCount(env.DB, c.id);
      const data = {
        slug: c.slug,
        title: c.title,
        summary: c.summary,
        page_text: c.body_markdown,
        organizer: c.organization_name,
        recipients: c.recipients === "all" ? "senators and representative" : c.recipients === "senate" ? "senators only" : "representative only",
        accepts_personal_stories: Boolean(c.allow_stories),
        people_joined: counts.people,
        goal: c.goal,
        closes: c.ends_at ? formatEnd(c.ends_at, c.ends_tz) : null,
        closes_at: c.ends_at,
        letter: { subject: v.subject, text: v.letter_text, version: v.version_number },
        url: `${siteUrl()}/c/${c.slug}`,
      };
      return ok(JSON.stringify(data, null, 2), data);
    },
  );

  server.registerTool(
    "list_topics",
    {
      title: "List topics",
      description: "What people are writing to Congress about this week, plus the policy areas Congress uses. Returns topic slugs for list_campaigns.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => {
      const [trending, areas] = await Promise.all([
        trendingTopics(env.DB, { limit: 12 }),
        env.DB.prepare("SELECT slug, name FROM issues WHERE kind = 'policy_area' ORDER BY name").all<{ slug: string; name: string }>(),
      ]);
      const data = { trending_this_week: trending.map((t) => ({ slug: t.slug, name: t.name, people: t.count })), policy_areas: areas.results };
      return ok(JSON.stringify(data, null, 2), data);
    },
  );

  server.registerTool(
    "prepare_message",
    {
      title: "Prepare a message for the person to send",
      description: [
        "Prepare a message to the person's own legislators. This does NOT send it.",
        "Democracy.io emails the person a link; the message is delivered only after they open it, review it and press Send.",
        "Use the address_token from find_legislators. Ask the person for their real first name, last name and email; never make them up.",
        "To join a campaign, pass campaign_slug; leave message empty to send the campaign letter as written, or pass the letter with the person's own story added. Preserve all bracketed office fields exactly.",
        "Leave out a greeting and a signature: each office gets its own greeting (\"Dear Senator Durbin,\"), and the letter is signed with the person's name, city and state.",
      ].join(" "),
      inputSchema: z.object({
        address_token: z.string().max(2000),
        recipients: z.array(z.string().max(10)).max(3).optional().describe("bioguide_ids to write to; defaults to all of the person's legislators who can receive messages"),
        subject: z.string().max(MAX_SUBJECT).optional(),
        message: z.string().max(MAX_MESSAGE).optional(),
        campaign_slug: z.string().max(80).optional(),
        first_name: z.string().max(60),
        last_name: z.string().max(60),
        email: z.string().max(200),
        phone: z.string().max(30).optional(),
        prefix: z.string().max(10).optional().describe("e.g. Mr., Ms., Mx., Dr.; some offices require one, and the person can pick it when confirming"),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    async (input) => {
      const signed = await readMcpAddress(input.address_token);
      if (!signed) return fail("The address_token is invalid or expired. Call find_legislators again.");
      const address = await currentAddress(signed);

      let legislators = await legislatorsFor(address);
      // Never leave the House member out quietly: go ahead only if just the senators were asked for.
      if (address.houseUnknown && !(input.recipients?.length && input.recipients.every((r) => legislators.some((l) => l.bioguideId === r.toUpperCase())))) {
        return fail("Couldn't check which House district this address is in. List only the senators in recipients, or try again later.");
      }
      const joined = input.campaign_slug ? await loadCampaign(input.campaign_slug) : null;
      if (input.campaign_slug && !joined) return fail("No open campaign with that slug.");
      if (joined) legislators = legislators.filter((l) => campaignAllows(joined, l));
      if (input.recipients && input.recipients.length === 0) return fail("recipients is empty. Leave it out to write to all of the person's legislators who can take messages.");
      const wanted = input.recipients ? new Set(input.recipients.map((r) => r.toUpperCase())) : null;
      const valid = () =>
        legislators.map((l) => `${l.bioguideId} (${recipientName(l)}${noFormOffice(l.bioguideId) ? ", can't take messages" : ""})`).join(", ");
      if (wanted && legislators.filter((l) => wanted.has(l.bioguideId)).length !== wanted.size) {
        return fail(`Some recipients aren't this person's legislators${joined ? " for this campaign" : ""}. Valid: ${valid()}.`);
      }
      // By default, everyone whose office can take a message; say who was left out and why.
      const candidates = wanted ? legislators.filter((l) => wanted.has(l.bioguideId)) : legislators;
      const { forms: candidateForms } = await formsFor(candidates.map((l) => l.bioguideId));
      const canTake = (l: Legislator) => candidateForms.find((f) => f.bioguideId === l.bioguideId)?.supported !== false;
      const skipped = wanted ? [] : candidates.filter((l) => !canTake(l));
      const picked = wanted ? candidates : candidates.filter(canTake);
      if (!picked.length) {
        return fail(
          `None of this person's legislators${joined ? " for this campaign" : ""} can take messages through Democracy.io right now. ${skipped
            .map((l) => `${recipientName(l)}: ${otherWay(l)}.`)
            .join(" ")}`.trim(),
        );
      }

      let subject = (input.subject ?? "").trim();
      let message = (input.message ?? "").replace(/\r\n/g, "\n").trim();
      if (joined) {
        if (!message) message = joined.version.letter_text;
        else if (!joined.campaign.allow_stories) return fail("This campaign only accepts its letter as written. Leave message empty.");
        if (!subject) subject = joined.version.subject;
      }
      const phone = formatPhone(input.phone);
      const sender = {
        namePrefix: input.prefix?.trim() || undefined,
        firstName: input.first_name.trim(),
        lastName: input.last_name.trim(),
        email: input.email.trim(),
        phone: phone.phone,
      };
      const errors = validateSend({ subject, message, recipients: picked, sender });
      if (input.phone && !phone.phone) errors.push("Phone numbers need 10 digits.");
      const forms = candidateForms.filter((f) => picked.some((l) => l.bioguideId === f.bioguideId));
      // The person picks a title on the confirmation page if the assistant didn't give an accepted one.
      errors.push(...officeErrors(forms, picked.map((l) => officeFor(l, joined)), message, sender, { checkPrefix: false, subject, place: placeLine(address.components, address.state) }));
      if (errors.length) return fail(errors.join(" "));

      const ek = await emailKey(sender.email);
      const limits = await Promise.all([
        ctx.ipHash ? hit(env.DB, `mcp-prep:${ctx.ipHash}`, { limit: MCP_LIMITS.preparesPerIpHour, windowSeconds: 3600 }) : { ok: true },
        hit(env.DB, `mcp-prep-h:${ek}`, { limit: MCP_LIMITS.preparesPerEmailHour, windowSeconds: 3600 }),
        hit(env.DB, `mcp-prep-d:${ek}`, { limit: MCP_LIMITS.preparesPerEmailDay, windowSeconds: 86400 }),
      ]);
      if (limits.some((l) => !l.ok)) return fail("Too many messages have been prepared for this email or connection recently. Try again later.");

      const { token } = await createPendingSend(env.DB, {
        address,
        bioguideIds: picked.map((l) => l.bioguideId),
        subject,
        message,
        campaignSlug: joined?.campaign.slug ?? null,
        campaignVersionId: joined?.version.id ?? null,
        templateHash: joined ? await templateHash(joined) : undefined,
        sender,
        client: ctx.clientName,
      });
      const link = `${siteUrl()}/confirm?t=${token}`;
      // A campaign that closes before the link expires: the deadline is the real limit.
      const closesFirst = joined?.campaign.ends_at && Date.parse(joined.campaign.ends_at) < Date.now() + PENDING_TTL_HOURS * 3_600_000;
      const window = closesFirst ? `the campaign closes ${formatEnd(joined!.campaign.ends_at!, joined!.campaign.ends_tz)}, so send it before then` : `the link works for ${PENDING_TTL_HOURS} hours`;
      const names = picked.map(recipientName).join(", ");
      try {
        await sendEmail({
          to: sender.email,
          subject: `Review and send your message to ${picked.length === 1 ? recipientName(picked[0]) : "Congress"}`,
          text: [
            `An AI assistant prepared a message from you to ${names}. Nothing has been sent yet.`,
            "",
            `Review it and send it here (${window}):`,
            link,
            "",
            "If you didn't ask an assistant to do this, ignore this email and nothing will be sent.",
            "",
            "— Democracy.io",
          ].join("\n"),
          html: simpleHtml(
            [
              `An AI assistant prepared a message from you to ${names}. Nothing has been sent yet.`,
              `Subject: ${subject}`,
              `${window.charAt(0).toUpperCase()}${window.slice(1)}. If you didn't ask an assistant to do this, ignore this email and nothing will be sent.`,
            ],
            { label: "Review and send", url: link },
          ),
        });
      } catch {
        return fail("Democracy.io couldn't send the confirmation email just now. Try again in a few minutes.");
      }
      const data = {
        status: "awaiting_confirmation",
        emailed: maskEmail(sender.email),
        recipients: picked.map(describeLegislator),
        ...(skipped.length ? { not_sent_to: skipped.map(describeLegislator) } : {}),
        expires_in_hours: PENDING_TTL_HOURS,
        ...(closesFirst ? { campaign_closes_at: joined!.campaign.ends_at } : {}),
      };
      const skippedText = skipped.length
        ? ` Not sent to ${skipped.map((l) => `${recipientName(l)} (the office can't take messages through Democracy.io; ${otherWay(l)})`).join(", ")}: tell the person.`
        : "";
      return ok(
        `Prepared. We emailed ${maskEmail(sender.email)} a link to review and send the message to ${names}. Nothing is sent until they open the email and press Send (${window}). Ask them to check their inbox and spam folder.${skippedText}`,
        data,
      );
    },
  );

  return server;
}
