import { useEffect } from "react";
import { data, Form, Link, redirect, useNavigation } from "react-router";
import { claimGuestLetters, guestSentCookie } from "~/lib/receipts.server";
import { messageHistory } from "~/lib/account.server";
import { HANDLE_INPUT } from "~/lib/constants";
import { campaignStatusLabel } from "~/lib/campaign-status";
import type { Route } from "./+types/account";
import { ErrorList, Page, buttonDark, buttonOutline, inputClass, labelClass } from "~/components/site";
import { env } from "~/lib/config.server";
import { isJoinable, type CampaignRow } from "~/lib/campaigns.server";
import { deleteAccount, pagePath, requireUser, sessionCookie, signOut } from "~/lib/auth.server";
import { llmFromEnv, moderate } from "~/lib/moderation.server";
import { VISIBILITY_OPTIONS } from "~/lib/visibility";
import { formatDay, useTimeZone } from "~/lib/time-zone";

export function meta() {
  return [{ title: "Your account · Democracy.io" }, { name: "robots", content: "noindex" }];
}

async function saveGuest(request: Request, user: { id: string; email: string }, ref: string): Promise<never> {
  const { saved, cookie } = await claimGuestLetters(env.DB, request, user, ref);
  if (saved === null) throw redirect("/account");
  throw redirect(saved ? "/account?saved=1" : "/account?saved=0", {
    headers: cookie ? { "Set-Cookie": cookie } : undefined,
  });
}

export async function loader({ request }: Route.LoaderArgs) {
  const url = new URL(request.url);
  const ref = url.searchParams.get("save");
  const site = request.headers.get("Sec-Fetch-Site");
  if (ref !== null && (site === "cross-site" || site === "same-site")) throw redirect("/account?saved=0");

  const user = await requireUser(env.DB, request);
  const profile = await env.DB.prepare("SELECT handle, display_name, bio, visibility, show_topics, show_campaigns, show_letters, moderation_status FROM profiles WHERE user_id = ?")
    .bind(user.id)
    .first<{ handle: string | null; display_name: string | null; bio: string | null; visibility: string | null; show_topics: number; show_campaigns: number; show_letters: number; moderation_status: string }>();
  if (!profile?.visibility) throw redirect("/welcome?next=" + encodeURIComponent(pagePath(url.pathname + url.search)));

  if (ref !== null) return saveGuest(request, user, ref);

  const [saved, facts, messages, campaigns] = await Promise.all([
    env.DB.prepare("SELECT name_prefix, first_name, last_name, phone FROM saved_details WHERE user_id = ?").bind(user.id).first<{ name_prefix: string | null; first_name: string | null; last_name: string | null; phone: string | null }>(),
    env.DB.prepare("SELECT id, text FROM about_facts WHERE user_id = ? ORDER BY created_at").bind(user.id).all<{ id: string; text: string }>(),
    messageHistory(env.DB, user.id),
    env.DB.prepare("SELECT slug, title, status, moderation_status, ends_at FROM campaigns WHERE organizer_user_id = ? ORDER BY created_at DESC").bind(user.id).all<{
      slug: string; title: string; status: CampaignRow["status"]; moderation_status: CampaignRow["moderation_status"]; ends_at: string | null;
    }>(),
  ]);
  return {
    email: user.email,
    saveNotice: url.searchParams.get("saved"),
    profile,
    saved,
    facts: facts.results,
    messages: messages.results,
    campaigns: campaigns.results.map((c) => ({ ...c, embeddable: isJoinable(c) })),
  };
}

async function endSession(path: string, session: string): Promise<never> {
  const headers = new Headers({ "Set-Cookie": session });
  headers.append("Set-Cookie", await guestSentCookie.serialize("", { maxAge: 0 }));
  throw redirect(path, { headers });
}

export async function action({ request }: Route.ActionArgs) {
  const user = await requireUser(env.DB, request);
  const form = await request.formData();
  const intent = String(form.get("intent"));
  const s = (k: string) => String(form.get(k) ?? "").trim();

  if (intent === "save-guest") {
    const ref = s("ref");
    // The card named one account: if another tab has since switched accounts, don't save to the new one.
    if (s("account") !== user.id) throw redirect("/account");
    // Like the GET path: finish choosing profile visibility before anything is added.
    const profile = await env.DB.prepare("SELECT visibility FROM profiles WHERE user_id = ?").bind(user.id).first<{ visibility: string | null }>();
    if (!profile?.visibility) throw redirect("/welcome?next=" + encodeURIComponent(/^[0-9a-f]{32}$/.test(ref) ? `/account?save=${ref}` : "/account"));
    return saveGuest(request, user, ref);
  }
  if (intent === "signout") {
    return endSession("/", await signOut(env.DB, request));
  }
  if (intent === "delete") {
    if (s("confirm").toLowerCase() !== "delete") return data({ intent, errors: ['Type "delete" to confirm.'] }, { status: 400 });
    await deleteAccount(env.DB, user.id);
    return endSession("/?deleted=1", await sessionCookie.serialize("", { maxAge: 0 }));
  }
  if (intent === "profile") {
    const visibility = s("visibility");
    const handle = s("handle").toLowerCase() || null;
    const displayName = s("displayName") || null;
    const bio = s("bio") || null;
    const errors: string[] = [];
    if (!["private", "selective", "public"].includes(visibility)) errors.push("Choose who can see your profile.");
    if (handle && !/^[a-z0-9-]{3,30}$/.test(handle)) errors.push("Profile link: 3 to 30 lowercase letters, numbers or dashes.");
    if (displayName && displayName.length > 60) errors.push("Keep your display name under 60 characters.");
    if (bio && bio.length > 500) errors.push("Keep your bio under 500 characters.");
    if (visibility !== "private" && !handle) errors.push("Pick a profile link so your public page has a web address.");
    if (handle) {
      const taken = await env.DB.prepare("SELECT 1 FROM profiles WHERE handle = ? AND user_id <> ?").bind(handle, user.id).first();
      if (taken) errors.push("That profile link is taken.");
    }
    if (errors.length) return data({ intent, errors }, { status: 400 });
    await env.DB.prepare(
      `UPDATE profiles SET visibility = ?, handle = ?, display_name = ?, bio = ?, show_topics = ?, show_campaigns = ?, show_letters = ?,
         moderation_status = 'pending', updated_at = ? WHERE user_id = ?`,
    )
      .bind(visibility, handle, displayName, bio, +(form.get("showTopics") === "on"), +(form.get("showCampaigns") === "on"), +(form.get("showLetters") === "on"), new Date().toISOString(), user.id)
      .run();
    if (visibility !== "private" && (displayName || bio)) {
      await moderate(env.DB, llmFromEnv(env), { type: "profile", id: user.id, text: `Name: ${displayName ?? ""}\nHandle: ${handle}\nBio: ${bio ?? ""}` }, "edit");
    }
    return { intent, saved: true, errors: null };
  }
  if (intent === "details") {
    await env.DB.prepare(
      `INSERT INTO saved_details (user_id, name_prefix, first_name, last_name, phone, updated_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (user_id) DO UPDATE SET name_prefix = excluded.name_prefix, first_name = excluded.first_name, last_name = excluded.last_name,
         phone = excluded.phone, updated_at = excluded.updated_at`,
    )
      .bind(user.id, s("prefix") || null, s("firstName").slice(0, 60) || null, s("lastName").slice(0, 60) || null, s("phone").slice(0, 30) || null, new Date().toISOString())
      .run();
    return { intent, saved: true, errors: null };
  }
  if (intent === "add-fact") {
    const text = s("fact");
    if (!text || text.length > 200) return data({ intent, errors: ["Facts are short: up to 200 characters."] }, { status: 400 });
    const n = await env.DB.prepare("SELECT count(*) AS n FROM about_facts WHERE user_id = ?").bind(user.id).first<{ n: number }>();
    if ((n?.n ?? 0) >= 20) return data({ intent, errors: ["You can save up to 20 facts."] }, { status: 400 });
    await env.DB.prepare("INSERT INTO about_facts (id, user_id, text) VALUES (?, ?, ?)").bind(crypto.randomUUID(), user.id, text).run();
    return { intent, saved: true, errors: null };
  }
  if (intent === "remove-fact") {
    await env.DB.prepare("DELETE FROM about_facts WHERE id = ? AND user_id = ?").bind(s("id"), user.id).run();
    return { intent, saved: true, errors: null };
  }
  return data({ intent, errors: ["Unknown action."] }, { status: 400 });
}

function Section({ id, title, children, intro }: { id: string; title: string; children: React.ReactNode; intro?: string }) {
  return (
    <section aria-labelledby={id} className="flex flex-col gap-4 border-t border-line pt-8">
      <div>
        <h2 id={id} className="font-display text-2xl font-semibold">{title}</h2>
        {intro && <p className="mt-1 text-[15px] text-muted">{intro}</p>}
      </div>
      {children}
    </section>
  );
}

export default function Account({ loaderData: d, actionData }: Route.ComponentProps) {
  const nav = useNavigation();
  const tz = useTimeZone();
  useEffect(() => {
    if (d.saveNotice === null) return;
    const url = new URL(window.location.href);
    url.searchParams.delete("saved");
    window.history.replaceState(window.history.state, "", url);
  }, [d.saveNotice]);
  const busy = nav.state === "submitting";
  const flash = (intent: string) =>
    actionData?.intent === intent ? (
      actionData.errors ? <ErrorList errors={actionData.errors} /> : <p role="status" className="text-sm font-medium text-success">Saved.</p>
    ) : null;
  return (
    <Page>
      <main className="mx-auto flex max-w-[820px] flex-col gap-8 px-6 pt-12 pb-20">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="font-display text-4xl font-bold">Your account</h1>
            <p className="mt-2 text-[15px] text-muted">Signed in as {d.email}</p>
          </div>
          <Form method="post" action="/account">
            <button name="intent" value="signout" className={buttonOutline}>Sign out</button>
          </Form>
        </div>

        <Section id="msgs-h" title="Messages you've sent">
          {d.saveNotice === "1" && d.messages.length > 0 && <p role="status" className="rounded-[6px] border border-line bg-success-tint p-3.5 text-[15px] font-medium text-success">We added the message you just sent to your account.</p>}
          {d.saveNotice === "0" && (
            <p role="status" className="rounded-[6px] border border-line bg-sand p-3.5 text-[15px] text-body">
              You're signed in, but we couldn't add that message to your account. This doesn't change whether it was delivered. To add it, open the receipt in the browser you sent it from, within 6 hours of sending, and sign in there. If you sent it more than once, use the email address you put on it.
            </p>
          )}
          {d.messages.length === 0 ? (
            <p className="text-body">Nothing yet. <Link to="/">Write to your legislators</Link>.</p>
          ) : (
            <ul className="flex flex-col divide-y divide-line rounded-xl border border-line">
              {d.messages.map((m) => (
                <li key={m.batch_id} className="flex flex-col gap-1 p-4">
                  <span className="font-semibold">{m.subject}</span>
                  <span className="text-sm text-muted">
                    {formatDay(m.at, tz)} · to {m.recipients}
                    {m.is_public ? " · public letter" : ""}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Section>

        <Section id="camps-h" title="Your campaigns">
          {d.campaigns.length === 0 ? (
            <p className="text-body"><Link to="/campaigns/new">Start a campaign</Link>: write the letter once and share it.</p>
          ) : (
            <ul className="flex flex-col divide-y divide-line rounded-xl border border-line">
              {d.campaigns.map((c) => (
                <li key={c.slug} className="flex flex-wrap items-center justify-between gap-2 p-4">
                  <Link to={`/c/${c.slug}`} className="font-semibold">{c.title}</Link>
                  <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted">
                    {campaignStatusLabel(c.status, c.ends_at)}
                    {c.moderation_status === "blocked" ? " · blocked" : ""}
                    {c.embeddable && (
                      <Link to={`/c/${c.slug}#embed`} className="inline-flex min-h-[44px] items-center underline" aria-label={`Embed on your site: ${c.title}`}>
                        Embed on your site
                      </Link>
                    )}
                    {c.status !== "draft" && (
                      <Link to={`/c/${c.slug}/stats`} className="inline-flex min-h-[44px] items-center underline" aria-label={`Results: ${c.title}`}>
                        Results
                      </Link>
                    )}
                    <Link to={`/c/${c.slug}/edit`} className="inline-flex min-h-[44px] items-center underline" aria-label={`Edit: ${c.title}`}>
                      Edit
                    </Link>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Section>

        <Section id="details-h" title="Saved details" intro="Private. Used to fill in the message form; never shown to anyone.">
          <Form method="post" action="/account" className="grid grid-cols-[repeat(auto-fit,minmax(180px,1fr))] gap-3">
            <input type="hidden" name="intent" value="details" />
            <label className={labelClass}>
              Prefix
              <select name="prefix" defaultValue={d.saved?.name_prefix ?? ""} className={inputClass}>
                <option value="">—</option>
                {["Mr.", "Ms.", "Mrs.", "Mx.", "Dr."].map((p) => <option key={p}>{p}</option>)}
              </select>
            </label>
            <label className={labelClass}>First name<input name="firstName" defaultValue={d.saved?.first_name ?? ""} className={inputClass} /></label>
            <label className={labelClass}>Last name<input name="lastName" defaultValue={d.saved?.last_name ?? ""} className={inputClass} /></label>
            <label className={labelClass}>Phone<input name="phone" type="tel" defaultValue={d.saved?.phone ?? ""} className={inputClass} /></label>
            <div className="col-span-full flex items-center gap-3">
              <button className={buttonDark} disabled={busy}>Save details</button>
              {flash("details")}
            </div>
          </Form>
        </Section>

        <Section id="facts-h" title="About you" intro='Short facts you can add to a message with one tap, like "Public school teacher, 12 years" or "Parent of two". Private.'>
          {d.facts.length > 0 && (
            <ul className="flex flex-wrap gap-2">
              {d.facts.map((f) => (
                <li key={f.id}>
                  <Form method="post" action="/account" className="inline-flex items-center gap-1 rounded-full border border-tint-line bg-tint py-1.5 pr-1.5 pl-3 text-sm text-alert-ink">
                    <input type="hidden" name="intent" value="remove-fact" />
                    <input type="hidden" name="id" value={f.id} />
                    {f.text}
                    <button aria-label={`Remove "${f.text}"`} className="cursor-pointer rounded-full border-0 bg-transparent px-1.5 text-base leading-none text-alert-ink hover:bg-paper">×</button>
                  </Form>
                </li>
              ))}
            </ul>
          )}
          <Form key={d.facts.length} method="post" action="/account" className="flex flex-wrap gap-2">
            <input type="hidden" name="intent" value="add-fact" />
            <label className="sr-only" htmlFor="fact">New fact</label>
            <input id="fact" name="fact" maxLength={200} placeholder="e.g. Navy veteran" className={`${inputClass} max-w-[360px] flex-1`} />
            <button className={buttonOutline} disabled={busy}>Add</button>
          </Form>
          {flash("add-fact")}
        </Section>

        <Section id="profile-h" title="Profile" intro="Never shows your address, email or phone.">
          <Form method="post" action="/account" className="flex flex-col gap-4">
            <input type="hidden" name="intent" value="profile" />
            <fieldset className="flex flex-col gap-2.5">
              <legend className="mb-2 text-[15px] font-semibold">Who can see your profile</legend>
              {VISIBILITY_OPTIONS.map((o) => (
                <label key={o.value} className="flex cursor-pointer gap-3 rounded-xl border border-line p-3.5 has-[:checked]:border-ink has-[:checked]:bg-sand">
                  <input type="radio" name="visibility" value={o.value} defaultChecked={d.profile.visibility === o.value} className="mt-1 size-4 accent-link" />
                  <span>
                    <span className="block font-semibold">{o.title}</span>
                    <span className="block text-sm text-body">{o.body}</span>
                  </span>
                </label>
              ))}
            </fieldset>
            <div className="grid grid-cols-[repeat(auto-fit,minmax(220px,1fr))] gap-3">
              <label className={labelClass}>
                <span>Profile link <span className="block text-sm font-normal text-muted">Your profile page's web address, not your home address. Letters, numbers or dashes.</span></span>
                <span className="flex items-center gap-1 text-[15px] font-normal text-muted">
                  democracy.io/u/
                  <input name="handle" defaultValue={d.profile.handle ?? ""} {...HANDLE_INPUT} className={inputClass} />
                </span>
              </label>
              <label className={labelClass}>Display name<input name="displayName" maxLength={60} defaultValue={d.profile.display_name ?? ""} className={inputClass} /></label>
            </div>
            <label className={labelClass}>Bio<textarea name="bio" rows={3} maxLength={500} defaultValue={d.profile.bio ?? ""} className={inputClass} /></label>
            <fieldset className="flex flex-col gap-2">
              <legend className="mb-1 text-[15px] font-semibold">With "Public with what I choose", show:</legend>
              {[
                ["showTopics", "Topics I write about", d.profile.show_topics],
                ["showCampaigns", "Campaigns I started", d.profile.show_campaigns],
                ["showLetters", "Letters I marked public", d.profile.show_letters],
              ].map(([name, label, on]) => (
                <label key={name as string} className="flex items-center gap-2.5 text-[15px]">
                  <input type="checkbox" name={name as string} defaultChecked={Boolean(on)} className="size-4 accent-link" />
                  {label}
                </label>
              ))}
            </fieldset>
            <div className="flex flex-wrap items-center gap-3">
              <button className={buttonDark} disabled={busy}>Save profile</button>
              {d.profile.handle && d.profile.visibility !== "private" && <Link to={`/u/${d.profile.handle}`}>View your profile</Link>}
              {flash("profile")}
            </div>
            {d.profile.moderation_status === "blocked" && (
              <p className="text-sm text-danger">Your profile text was hidden by our automated review. Edit it and save again for a new review.</p>
            )}
          </Form>
        </Section>

        <Section id="data-h" title="Your data">
          <p className="text-[15px] text-body">
            Download everything we hold about you as a JSON file: <a href="/account/export" download>Export my data</a>.
          </p>
          <details className="rounded-xl border border-alert-line p-4">
            <summary className="cursor-pointer font-semibold text-danger">Delete my account</summary>
            <Form method="post" action="/account" className="mt-3 flex flex-col gap-3">
              <input type="hidden" name="intent" value="delete" />
              <p className="text-[15px] text-body">
                This deletes your account, saved details, facts and profile, and ends your campaigns. Messages still waiting to send are cancelled. Messages already delivered to Congress
                can't be recalled; we keep them only as anonymous records with your name on them removed from public view.
              </p>
              {flash("delete")}
              <label className={labelClass}>
                Type "delete" to confirm
                <input name="confirm" autoComplete="off" className={`${inputClass} max-w-[240px]`} />
              </label>
              <button className="self-start cursor-pointer rounded-lg border-0 bg-[#A3201A] px-4 py-2.5 font-semibold text-white ring-1 ring-danger hover:bg-[#8a1b16]">Delete my account</button>
            </Form>
          </details>
        </Section>
      </main>
    </Page>
  );
}
