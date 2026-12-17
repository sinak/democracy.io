import { data, Form, Link, redirect, useNavigation } from "react-router";
import type { Route } from "./+types/sign-in";
import { ErrorList, Page, buttonPrimary, inputClass, labelClass } from "~/components/site";
import { env, siteUrl } from "~/lib/config.server";
import { createSignInToken, getUser, safeRedirect } from "~/lib/auth.server";
import { SIGN_IN_TTL_MINUTES } from "~/lib/constants";
import { hashIp, sha256Hex } from "~/lib/crypto.server";
import { pendingGuestSave, SAVE_PATH } from "~/lib/receipts.server";
import { hit } from "~/lib/rate-limit.server";
import { clientIp } from "~/lib/flow.server";
import { sendEmail, simpleHtml } from "~/lib/email.server";
import { siteOrigin, siteSocialMeta } from "~/lib/og/meta";

export function meta({ matches, location }: Route.MetaArgs) {
  // "Start a campaign" sends people who aren't signed in here: its shared link should say so.
  const campaign = new URLSearchParams(location.search).get("next")?.startsWith("/campaigns/new");
  return [
    { title: "Sign in · Democracy.io" },
    { name: "robots", content: "noindex" },
    ...(campaign
      ? siteSocialMeta("campaigns", { origin: siteOrigin(matches), path: "/campaigns/new", title: "Start a campaign on Democracy.io", description: "Write a letter others can send to their own members of Congress, with your story or theirs." })
      : siteSocialMeta("home", { origin: siteOrigin(matches), path: "/", title: "Write to Congress in two minutes", description: "Write to your representative and senators in two minutes. Free and nonpartisan, and we never sell your information." })),
  ];
}

const BROWSER_TIP = "Open the link in this browser so we can add your message. If your email app opens a different browser, copy the link into this one.";

export async function loader({ request }: Route.LoaderArgs) {
  const next = safeRedirect(new URL(request.url).searchParams.get("next"));
  if (await getUser(env.DB, request)) throw redirect(next);
  return { next, saving: await pendingGuestSave(request, next, "sign-in") };
}

export async function action({ request }: Route.ActionArgs) {
  const form = await request.formData();
  const email = String(form.get("email") ?? "").trim().toLowerCase();
  const next = safeRedirect(String(form.get("next") ?? ""));
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
    return data({ sent: false, errors: ["Enter a valid email address."], email }, { status: 400 });
  }
  const ip = await hashIp(env.IP_SALT ?? "", clientIp(request));
  const checks = await Promise.all([
    hit(env.DB, `signin:${await sha256Hex(email)}`, { limit: 5, windowSeconds: 3600 }),
    ip ? hit(env.DB, `signin-ip:${ip}`, { limit: 20, windowSeconds: 3600 }) : { ok: true },
  ]);
  if (checks.some((c) => !c.ok)) {
    return data({ sent: false, errors: ["Too many sign-in emails. Please wait an hour and try again."], email }, { status: 429 });
  }
  // A stale form can still post an old signed payload containing submission IDs.
  // Keep valid references even without the cookie so /account can explain a missed save.
  const target = new URL(next, request.url);
  const invalidSave = target.pathname === "/account" && target.searchParams.has("save") && !SAVE_PATH.test(next);
  const saving = await pendingGuestSave(request, next, "sign-in");
  const token = await createSignInToken(env.DB, email, invalidSave ? "/account?saved=0" : next);
  const link = `${siteUrl()}/auth/verify?token=${token}`;
  try {
    await sendEmail({
      to: email,
      subject: "Your Democracy.io sign-in link",
      text: `Click to sign in to Democracy.io:\n\n${link}\n\n${saving ? BROWSER_TIP + "\n\n" : ""}The link works once and expires in ${SIGN_IN_TTL_MINUTES} minutes. If you didn't ask for it, you can ignore this email.`,
      html: simpleHtml(
        [
          `Click the button to sign in to Democracy.io. The link works once and expires in ${SIGN_IN_TTL_MINUTES} minutes.`,
          ...(saving ? [BROWSER_TIP] : []),
          "If you didn't ask for it, you can ignore this email.",
        ],
        { label: "Sign in", url: link },
      ),
    });
  } catch {
    return data({ sent: false, errors: ["We couldn't send the email just now. Please try again in a few minutes."], email }, { status: 503 });
  }
  // Same answer whether or not the account exists, so emails can't be probed.
  return { sent: true, errors: null, email };
}

export default function SignIn({ loaderData, actionData }: Route.ComponentProps) {
  const nav = useNavigation();
  return (
    <Page>
      <main className="mx-auto flex max-w-[480px] flex-col gap-5 px-6 pt-14 pb-20">
        {actionData?.sent ? (
          <div role="status" className="flex flex-col gap-3">
            <h1 className="font-display text-4xl font-bold">Check your email</h1>
            <p className="text-lg text-body">
              We sent a sign-in link to <strong>{actionData.email}</strong>. It works once and expires in {SIGN_IN_TTL_MINUTES} minutes.
            </p>
            {loaderData.saving && <p className="text-[15px] text-body">{BROWSER_TIP}</p>}
            <p className="text-[15px] text-muted">Nothing there? Check spam, or <Link className="-my-2 inline-flex min-h-[44px] items-center underline" to={`/sign-in?next=${encodeURIComponent(loaderData.next)}`}>try again</Link>.</p>
          </div>
        ) : (
          <>
            <div>
              <h1 className="font-display text-4xl font-bold">Sign in or create an account</h1>
              <p className="mt-3 text-[17px] text-body">
                {loaderData.saving
                  ? "No password. We'll email you a link, and once you're signed in we'll add the message you just sent to your account."
                  : "No password. We'll email you a link. An account is optional: it saves your details and keeps a history of what you've sent."}
              </p>
            </div>
            <Form method="post" action={`/sign-in?next=${encodeURIComponent(loaderData.next)}`} className="flex flex-col gap-3.5">
              <input type="hidden" name="next" value={loaderData.next} />
              <ErrorList errors={actionData?.errors} />
              <label className={labelClass}>
                Email
                <input name="email" type="email" required autoComplete="email" defaultValue={actionData?.email} className={inputClass} autoFocus />
              </label>
              <button className={buttonPrimary} disabled={nav.state === "submitting"}>
                {nav.state === "submitting" ? "Sending…" : "Email me a sign-in link"}
              </button>
            </Form>
            <p className="text-sm text-muted">
              By signing in you agree to our <Link to="/terms">terms</Link> and <Link to="/privacy">privacy policy</Link>.
            </p>
          </>
        )}
      </main>
    </Page>
  );
}
