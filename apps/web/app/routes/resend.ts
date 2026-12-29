import { acceptOffer, readOffer } from "~/lib/batch-letters.server";
import { env } from "~/lib/config.server";
import { hashIp } from "~/lib/crypto.server";
import { escapeHtml } from "~/lib/email-html";
import { clientIp } from "~/lib/flow.server";
import { heldDeps } from "~/lib/held-letters-env.server";
import { hit } from "~/lib/rate-limit.server";

// A standalone document keeps the link out of analytics and error and feedback scripts.
function page(message: string, button = false, status = 200) {
  return new Response(`<!doctype html><html lang="en"><meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Your message · Democracy.io</title>
    <style>body{font:18px/1.55 system-ui;color:#15171c;max-width:34rem;margin:8vh auto;padding:0 1.5rem}
    h1{font:700 2rem Georgia,serif}button{font:inherit;font-weight:600;background:#b63414;color:white;
    border:0;border-radius:8px;padding:.7rem 1.3rem;cursor:pointer}</style>
    <main>Democracy.io<h1>Your message to Congress</h1><p>${escapeHtml(message)}</p>
    ${button ? '<form method="post"><button>Send it again</button></form>' : ""}</main></html>`, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
      "Cache-Control": "private, no-store, no-transform",
      // Not no-referrer: browsers would then post the form with Origin: null, which the cross-site check refuses.
      "Referrer-Policy": "same-origin",
      "X-Robots-Tag": "noindex",
    },
  });
}

const gone = () => page("This link is no longer available.");

export async function loader({ request }: { request: Request }) {
  const deps = heldDeps();
  const offer = deps && await readOffer(deps, new URL(request.url).searchParams.get("t") ?? "");
  if (!offer) return gone();
  const date = new Date(offer.expires_at).toLocaleString("en-US", { dateStyle: "long", timeStyle: "short", timeZone: "America/Los_Angeles" });
  return page(`We couldn’t confirm delivery to ${offer.recipient_name}. Until ${date} Pacific time, you can ask us to check again and send the same message if it still hasn’t arrived. If the first copy arrives late, the office may get two.`, true);
}

export async function action({ request }: { request: Request }) {
  const deps = heldDeps();
  if (!deps || request.method !== "POST") return gone();
  const ip = await hashIp(env.IP_SALT ?? "", clientIp(request));
  if (ip && !(await hit(deps.db, `resend:${ip}`, { limit: 60, windowSeconds: 3600 })).ok) {
    return page("Too many attempts. Please try again later.", false, 429);
  }
  const result = await acceptOffer(deps, new URL(request.url).searchParams.get("t") ?? "");
  if (result === "later") return page("We couldn’t check delivery. Please try again later.", true, 503);
  if (result === "arrived") return page("Your message arrived. We didn’t send another copy.");
  if (result === "queued") return page("We’ll try to send your message again.");
  return gone();
}
