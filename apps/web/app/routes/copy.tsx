// A guest's copy of their message, opened from the link in their "Email me a copy" email
// (lib/message-copy.server.ts). The signed link is the only key, so the page is never cached or indexed.
import { ACTION_NETWORK_NOTE, ACTION_NETWORK_STATUS, NOT_SENT, OUTAGE_NOTE } from "~/lib/message-copy";
import { DeliveryNote } from "~/components/delivery-note";
import type { Route } from "./+types/copy";
import { Link } from "react-router";
import { Page } from "~/components/site";
import { readCopy } from "~/lib/message-copy.server";

const OFFICE_STATUS: Record<string, { text: string; tone: string }> = {
  ...NOT_SENT,
  submitted_unconfirmed: { text: "Delivery unconfirmed", tone: "text-body" },
  success: { text: "Delivered", tone: "text-success" },
  queued_an: { text: ACTION_NETWORK_STATUS, tone: "text-body" },
  queued: { text: "Still sending", tone: "text-body" },
  captcha_needed: { text: "Not delivered yet: the office's form asks for a CAPTCHA", tone: "text-link" },
  held: { text: "Waiting for a form fix. We'll email you the outcome.", tone: "text-body" },
  cancelled: { text: "Not sent: you cancelled it", tone: "text-muted" },
  error: { text: "Didn't go through", tone: "text-danger" },
};

export function meta() {
  return [{ title: "Your message · Democracy.io" }, { name: "robots", content: "noindex" }];
}

export async function loader({ request }: Route.LoaderArgs) {
  return { copy: await readCopy(new URL(request.url).searchParams.get("t")) };
}

export default function Copy({ loaderData: { copy } }: Route.ComponentProps) {
  return (
    <Page>
      <main className="mx-auto max-w-[720px] px-6 pt-12 pb-20">
        {copy === "missing" ? (
          <>
            <h1 className="font-display text-4xl font-bold">We can't find this message</h1>
            <p className="mt-4 text-lg text-body">If you sent it in the last few minutes, reload this page shortly. Otherwise, we don't have a copy to show you.</p>
          </>
        ) : copy ? (
          <>
            <h1 className="font-display text-4xl font-bold">Your message</h1>
            <p className="mt-2 text-[15px] text-muted">
              Written on{" "}
              {new Date(copy.sentAt).toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" })}.
            </p>
            <ul className="mt-4 flex flex-col gap-1 text-[15px]">
              {copy.offices.map((o) => (
                <li key={o.name} className="flex flex-wrap gap-x-2">
                  <span className="font-semibold text-ink">{o.name}</span>
                  <span className={OFFICE_STATUS[o.status]?.tone ?? "text-muted"}>
                    {o.outage && o.status === "held" ? `${OUTAGE_NOTE} We'll email you the outcome.`
                      : o.outage && o.status === "queued" ? OUTAGE_NOTE
                      : o.outage && o.status === "error" ? "The delivery service was down. We couldn't deliver your message."
                      : OFFICE_STATUS[o.status]?.text ?? "Status unknown"}
                  </span>
                  <DeliveryNote status={o.status} office={o} />
                </li>
              ))}
            </ul>
            {copy.offices.some((o) => o.status === "queued_an") && <p className="mt-2 text-sm text-body">{ACTION_NETWORK_NOTE}</p>}
            <article className="mt-8 rounded-[8px] border border-line bg-paper-2 p-5 text-[17px] leading-relaxed text-body sm:p-6">
              {copy.subject && <h2 className="mb-4 font-display text-xl font-semibold text-ink">{copy.subject}</h2>}
              <div className="whitespace-pre-wrap">{copy.body}</div>
              <p className="mt-4 text-[15px] text-muted">Signed with your name, city and state.</p>
            </article>
            {copy.note && <p className="mt-4 text-[15px] text-body">{copy.note}</p>}
            <p className="mt-6 text-[15px] text-muted">Save or print this page to keep it: the link stops working 30 days after you sent the message.</p>
          </>
        ) : (
          <>
            <h1 className="font-display text-4xl font-bold">This link has expired or is incomplete</h1>
            <p className="mt-4 text-lg text-body">Copy links work for 30 days.</p>
          </>
        )}
        <p className="mt-8">
          <Link to="/">Write another message</Link>
        </p>
      </main>
    </Page>
  );
}
