import { useState } from "react";
import { redirect } from "react-router";
import type { Route } from "./+types/auth.verify";
import { Page, buttonPrimary } from "~/components/site";
import { env } from "~/lib/config.server";
import { consumeSignInToken, safeRedirect, sessionCookie, signInTokenRedirect } from "~/lib/auth.server";
import { Link } from "react-router";

export function meta() {
  return [{ title: "Signing in · Democracy.io" }, { name: "robots", content: "noindex" }];
}

// Email scanners pre-fetch links with GET, which would burn a single-use token.
// So GET shows a button, and the POST from that button signs in.
export function loader({ request }: Route.LoaderArgs) {
  const token = new URL(request.url).searchParams.get("token") ?? "";
  return { token };
}

export async function action({ request }: Route.ActionArgs) {
  const token = String((await request.formData()).get("token") ?? "");
  const result = /^[0-9a-f]{64}$/.test(token) ? await consumeSignInToken(env.DB, token) : null;
  // "Get a new link" keeps where the old link was going (a campaign, say).
  if (!result) {
    const next = /^[0-9a-f]{64}$/.test(token) ? await signInTokenRedirect(env.DB, token) : null;
    return { error: true, next: safeRedirect(next) };
  }
  const profile = await env.DB.prepare("SELECT visibility FROM profiles WHERE user_id = ?").bind(result.user.id).first<{ visibility: string | null }>();
  const dest = profile?.visibility ? result.redirectTo : `/welcome?next=${encodeURIComponent(result.redirectTo)}`;
  throw redirect(dest, { headers: { "Set-Cookie": await sessionCookie.serialize(result.sessionToken) } });
}

export default function Verify({ loaderData, actionData }: Route.ComponentProps) {
  // A second tap would post the used token again and show "expired".
  const [busy, setBusy] = useState(false);
  return (
    <Page>
      <main className="mx-auto flex max-w-[480px] flex-col gap-5 px-6 pt-14 pb-20">
        {actionData?.error ? (
          <>
            <h1 className="font-display text-4xl font-bold">That link has expired</h1>
            <p className="text-lg text-body">Sign-in links work once and last 30 minutes. Ask for a new one.</p>
            <Link to={`/sign-in?next=${encodeURIComponent(actionData.next)}`} className={buttonPrimary + " self-start"}>Get a new link</Link>
          </>
        ) : (
          <form method="post" onSubmit={() => setBusy(true)} className="flex flex-col gap-4">
            <h1 className="font-display text-4xl font-bold">Sign in to Democracy.io</h1>
            <input type="hidden" name="token" value={loaderData.token} />
            <button disabled={busy} className={buttonPrimary}>Continue</button>
          </form>
        )}
      </main>
    </Page>
  );
}
