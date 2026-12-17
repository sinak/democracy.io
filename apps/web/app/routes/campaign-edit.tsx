import { data, Form, Link, redirect, useNavigation } from "react-router";
import { campaignStatusLabel } from "~/lib/campaign-status";
import type { Route } from "./+types/campaign-edit";
import { Page, buttonOutline } from "~/components/site";
import { CampaignForm } from "~/components/campaign-form";
import { env } from "~/lib/config.server";
import { requireUser } from "~/lib/auth.server";
import {
  campaignModerationTextFor,
  currentVersion,
  formValuesFrom,
  getCampaignBySlug,
  inputToFormValues,
  endedByDate,
  isJoinable,
  issueOptions,
  parseCampaignForm,
  setStatus,
  suggestChangeKind,
  updateCampaign,
  validateCampaign,
  versions,
} from "~/lib/campaigns.server";
import { llmFromEnv, moderate } from "~/lib/moderation.server";
import { DEFAULT_END_TZ, formatEnd, hasEnded, utcToZonedInput } from "~/lib/campaign-end";
import { formatDay, useTimeZone } from "~/lib/time-zone";

export function meta() {
  return [{ title: "Edit campaign · Democracy.io" }, { name: "robots", content: "noindex" }];
}

async function loadOwned(request: Request, slug: string) {
  const user = await requireUser(env.DB, request);
  const c = await getCampaignBySlug(env.DB, slug);
  if (!c || c.organizer_user_id !== user.id) throw data(null, { status: 404 });
  return c;
}

export async function loader({ params, request }: Route.LoaderArgs) {
  const c = await loadOwned(request, params.slug);
  const v = await currentVersion(env.DB, c);
  return {
    slug: c.slug,
    status: c.status,
    statusLabel: campaignStatusLabel(c.status, c.ends_at),
    // Closed by its end date (still "published"): a later date, or none, opens it again.
    endedOn: endedByDate(c) ? formatEnd(c.ends_at!, c.ends_tz) : null,
    embeddable: isJoinable(c),
    values: formValuesFrom(c, v),
    original: v ? { subject: v.subject, letter: v.letter_text } : null,
    version: v ? { number: v.version_number } : null,
    history: (await versions(env.DB, c.id)).map((x) => ({ number: x.version_number, subject: x.subject, created: x.created_at, kind: x.change_kind })),
    issues: await issueOptions(env.DB),
    saved: new URL(request.url).searchParams.get("saved") === "1",
  };
}

export async function action({ params, request }: Route.ActionArgs) {
  const c = await loadOwned(request, params.slug);
  const form = await request.formData();
  const intent = String(form.get("intent"));
  if (intent === "archive") {
    await setStatus(env.DB, c, "archived");
    throw redirect(`/c/${c.slug}`);
  }
  const parsed = parseCampaignForm(form);
  // End-time fields the organizer didn't touch keep what's saved now (another tab may have changed it).
  // (updateCampaign also leaves the saved end time alone then, in case another save lands first.)
  // With no end time, the zone still sets the days on the results page, so a new one is kept.
  const input = parsed.endsUntouched
    ? {
        ...parsed,
        endsAt: c.ends_at,
        endsTz: c.ends_at ? (c.ends_tz ?? DEFAULT_END_TZ) : parsed.endsTz,
        endsLocal: c.ends_at ? utcToZonedInput(c.ends_at, c.ends_tz ?? DEFAULT_END_TZ) : "",
      }
    : parsed;
  // "republish" reopens an ended campaign with what's on screen, so it's validated like a publish.
  const publishing = intent === "publish" || intent === "republish" || c.status === "published";
  const errors = validateCampaign(input, { publishing, previousEndsAt: c.ends_at });
  // Opening it to letters with an end time that has already passed would leave it closed.
  if ((intent === "publish" || intent === "republish") && hasEnded(input.endsAt)) errors.push("The end date has passed. Pick a later one, or remove it, to take letters again.");
  if (errors.length) return data({ errors, values: inputToFormValues(input) }, { status: 400 });

  const cur = await currentVersion(env.DB, c);
  const chosen = String(form.get("changeKind") ?? "");
  const kind = chosen === "major" || chosen === "minor" ? chosen : cur ? suggestChangeKind(cur.letter_text, input.letter, cur.subject, input.subject) : "minor";
  await updateCampaign(env.DB, c, input, kind);
  if (intent === "publish" || (intent === "republish" && c.status === "archived")) await setStatus(env.DB, c, "published");
  const fresh = await getCampaignBySlug(env.DB, c.slug);
  if (fresh?.status === "published" && fresh.moderation_status === "pending") {
    await moderate(env.DB, llmFromEnv(env), { type: "campaign", id: c.id, text: await campaignModerationTextFor(env.DB, c.id) }, intent === "save" ? "edit" : "publish");
  }
  throw redirect(intent === "draft" ? `/c/${c.slug}/edit?saved=1` : `/c/${c.slug}${intent === "publish" ? "?published=1" : ""}`);
}

export default function EditCampaign({ loaderData: d, actionData }: Route.ComponentProps) {
  const nav = useNavigation();
  const tz = useTimeZone();
  return (
    <Page>
      <main className="mx-auto max-w-[1180px] px-6 pt-9 pb-18">
        <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="font-display text-[clamp(2rem,4.5vw,2.5rem)] leading-tight font-bold">Edit campaign</h1>
            <p className="mt-2 text-[15px] text-muted">
              Status: {d.statusLabel} · <Link to={`/c/${d.slug}`}>View page</Link>
              {d.status !== "draft" && (
                <>
                  {" · "}
                  <Link to={`/c/${d.slug}/stats`}>See results</Link>
                </>
              )}
              {d.embeddable && (
                <>
                  {" · "}
                  <Link to={`/c/${d.slug}#embed`}>Embed on your site</Link>
                </>
              )}
            </p>
            {d.saved && <p role="status" className="mt-2 text-sm font-medium text-success">Draft saved.</p>}
          </div>
          {d.endedOn && (
            <p className="max-w-xs text-sm text-muted">This campaign closed on {d.endedOn}. To take letters again, set a later end date or remove it, then save.</p>
          )}
          {d.status === "published" && !d.endedOn && (
            <Form method="post">
              <button name="intent" value="archive" className={buttonOutline}>End campaign</button>
            </Form>
          )}
          {d.status === "archived" && (
            <p className="max-w-xs text-sm text-muted">This campaign has ended. Make any changes below, then choose "Save and reopen" to take letters again.</p>
          )}
        </div>
        <CampaignForm
          values={actionData?.values ?? d.values}
          issues={d.issues}
          errors={actionData?.errors}
          busy={nav.state === "submitting"}
          mode={d.status === "draft" ? "edit-draft" : "edit-published"}
          archived={d.status === "archived"}
          versionNote={d.version}
          original={d.status === "draft" ? null : d.original}
          savedEnds={{ endsAt: d.values.endsAt, endsTz: d.values.endsTz }}
        />
        {d.history.length > 1 && (
          <section className="mt-10 max-w-[720px]">
            <h2 className="font-display text-xl font-semibold">Letter versions</h2>
            <ul className="mt-3 flex flex-col divide-y divide-line rounded-xl border border-line">
              {d.history.map((h) => (
                <li key={h.number} className="flex flex-wrap justify-between gap-2 p-3 text-[15px]">
                  <span>Version {h.number}: {h.subject}</span>
                  <span className="text-muted">{formatDay(h.created, tz)}</span>
                </li>
              ))}
            </ul>
          </section>
        )}
      </main>
    </Page>
  );
}
