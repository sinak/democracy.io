import { useEffect, useRef, useState } from "react";
import { data, Form, redirect } from "react-router";
import { HANDLE_INPUT } from "~/lib/constants";
import type { Route } from "./+types/welcome";
import { ErrorList, Page, SiteHeader, buttonPrimary, inputClass, labelClass } from "~/components/site";
import { llmFromEnv, moderate } from "~/lib/moderation.server";
import { env } from "~/lib/config.server";
import { requireUser, safeRedirect } from "~/lib/auth.server";
import { pendingGuestSave } from "~/lib/receipts.server";
import { VISIBILITY_OPTIONS } from "~/lib/visibility";

export function meta() {
  return [{ title: "Choose who sees your profile · Democracy.io" }, { name: "robots", content: "noindex" }];
}

export async function loader({ request }: Route.LoaderArgs) {
  const user = await requireUser(env.DB, request);
  const profile = await env.DB.prepare("SELECT handle, visibility FROM profiles WHERE user_id = ?").bind(user.id).first<{ handle: string | null; visibility: string | null }>();
  const next = safeRedirect(new URL(request.url).searchParams.get("next"));
  // Already answered (a second tab, the back button, or a sign-in that started here): go on.
  if (profile?.visibility) throw redirect(next);
  return { next, handle: profile?.handle ?? null, saving: await pendingGuestSave(request, next, "welcome") };
}

export async function action({ request }: Route.ActionArgs) {
  const user = await requireUser(env.DB, request);
  const form = await request.formData();
  const v = String(form.get("visibility") ?? "");
  if (!["private", "selective", "public"].includes(v)) {
    return data({ errors: ["Choose one of the three options. You can change it any time."], values: { visibility: "", handle: String(form.get("handle") ?? "") } }, { status: 400 });
  }
  const current = await env.DB.prepare("SELECT handle FROM profiles WHERE user_id = ?").bind(user.id).first<{ handle: string | null }>();
  // Private needs no address, so whatever is in the box (a password manager may fill it) is ignored.
  const typed = v === "private" ? "" : String(form.get("handle") ?? "").trim().toLowerCase();
  const handle = typed || current?.handle || null;
  // A profile others can see needs an address to link to.
  if (v !== "private") {
    // What was chosen and typed comes back, so the form is still filled in without JavaScript.
    const values = { visibility: v, handle: typed };
    if (!handle) return data({ errors: ["Pick a profile link so your page has a web address, or choose \"Private\"."], values }, { status: 400 });
    if (!/^[a-z0-9-]{3,30}$/.test(handle)) return data({ errors: ["Profile link: 3 to 30 lowercase letters, numbers or dashes."], values }, { status: 400 });
    const taken = await env.DB.prepare("SELECT 1 FROM profiles WHERE handle = ? AND user_id <> ?").bind(handle, user.id).first();
    if (taken) return data({ errors: ["That profile link is taken. Try another."], values }, { status: 400 });
  }
  await env.DB.prepare("UPDATE profiles SET visibility = ?, handle = ?, updated_at = ? WHERE user_id = ?")
    .bind(v, handle, new Date().toISOString(), user.id)
    .run();
  if (handle && handle !== current?.handle) {
    await moderate(env.DB, llmFromEnv(env), { type: "profile", id: user.id, text: `Handle: ${handle}` }, "edit");
  }
  throw redirect(safeRedirect(String(form.get("next") ?? "")));
}


export default function Welcome({ loaderData, actionData }: Route.ComponentProps) {
  const values = actionData && "values" in actionData ? actionData.values : undefined;
  const [choice, setChoice] = useState<string | null>(values?.visibility || null);
  const form = useRef<HTMLFormElement>(null);
  // An option tapped before the page's JavaScript loaded (slow phone, restored tab) fired no change event.
  useEffect(() => {
    const checked = form.current?.querySelector<HTMLInputElement>('input[name="visibility"]:checked');
    if (checked) setChoice(checked.value);
  }, []);
  return (
    <Page header={loaderData.saving ? <SiteHeader minimal /> : undefined}>
      <main className="mx-auto flex max-w-[640px] flex-col gap-6 px-6 pt-14 pb-20">
        <div>
          <h1 className="font-display text-4xl font-bold">You're signed in. One question.</h1>
          <p className="mt-3 text-lg text-body">Who can see your Democracy.io profile? You can change this any time in your account.</p>
          {loaderData.saving && <p className="mt-3 text-[15px] text-body">Choose an option to finish adding the message you just sent to your account.</p>}
        </div>
        <Form ref={form} method="post" className="flex flex-col gap-4">
          <input type="hidden" name="next" value={loaderData.next} />
          <ErrorList errors={actionData?.errors} />
          <fieldset className="flex flex-col gap-3">
            <legend className="sr-only">Profile visibility</legend>
            {VISIBILITY_OPTIONS.map((o) => (
              <label key={o.value} className="flex cursor-pointer gap-3 rounded-xl border border-line p-4 has-[:checked]:border-ink has-[:checked]:bg-sand">
                <input type="radio" name="visibility" value={o.value} required defaultChecked={values?.visibility === o.value} onChange={() => setChoice(o.value)} className="mt-1 size-4 accent-link" />
                <span>
                  <span className="block font-semibold">{o.title}</span>
                  <span className="block text-[15px] text-body">{o.body}</span>
                </span>
              </label>
            ))}
          </fieldset>
          {/* Not shown (or checked, or sent) for Private, which needs no address. */}
          {!loaderData.handle && choice !== "private" && (
            <label className={labelClass}>
              Profile link
              <span className="text-sm font-normal text-muted">
                The web address of your profile page, not your home address. Letters, numbers or dashes{choice ? "." : "; needed unless you choose Private."}
              </span>
              <span className="flex items-center gap-1 text-[15px] font-normal text-muted">
                democracy.io/u/
                <input name="handle" {...HANDLE_INPUT} defaultValue={values?.handle} required={choice !== null} autoComplete="off" className={inputClass} />
              </span>
            </label>
          )}
          <button className={buttonPrimary + " self-start"}>Continue</button>
        </Form>
      </main>
    </Page>
  );
}
