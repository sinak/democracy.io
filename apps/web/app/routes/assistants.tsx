import { useState } from "react";
import { Link } from "react-router";
import type { Route } from "./+types/assistants";
import { Page, SITE_URL, buttonOutline } from "~/components/site";
import { siteUrl } from "~/lib/config.server";
import { siteOrigin, siteSocialMeta } from "~/lib/og/meta";

export function meta({ matches }: Route.MetaArgs) {
  const description = "Connect Claude, ChatGPT or another AI assistant to Democracy.io to find your legislators, read campaigns and prepare a message that you confirm by email.";
  return [
    { title: "Use Democracy.io with your AI assistant" },
    { name: "description", content: description },
    { tagName: "link", rel: "canonical", href: `${SITE_URL}/assistants` },
    ...siteSocialMeta("assistants", { origin: siteOrigin(matches), path: "/assistants", title: "Use Democracy.io with your AI assistant", description }),
  ];
}

export function loader() {
  return { url: `${siteUrl()}/mcp` };
}

function CopyField({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="mt-3 flex max-w-xl flex-wrap items-center gap-2">
      <code className="min-w-0 flex-1 rounded-lg border border-line bg-sand px-4 py-3 font-mono text-[15px] break-all text-ink">{value}</code>
      <button
        type="button"
        className={buttonOutline}
        onClick={() => {
          navigator.clipboard?.writeText(value).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
          });
        }}
      >
        {copied ? "Copied" : "Copy"}
      </button>
      <span className="sr-only" aria-live="polite">{copied ? "Copied to clipboard" : ""}</span>
    </div>
  );
}

const TOOLS: Array<[string, string]> = [
  ["find_legislators", "Finds your two senators and your representative from your address."],
  ["list_topics", "Shows what people are writing to Congress about this week."],
  ["list_campaigns and get_campaign", "Reads campaigns and their letters, so you can join one."],
  ["prepare_message", "Prepares your message and emails you a link to review and send it."],
];

export default function Assistants({ loaderData }: Route.ComponentProps) {
  return (
    <Page>
      <main className="mx-auto max-w-[760px] px-6 pt-12 pb-20">
        <h1 className="font-display text-[clamp(2rem,5vw,2.75rem)] leading-tight font-bold">Use Democracy.io with your AI assistant</h1>
        <p className="mt-3 text-lg text-body">
          If you use Claude, ChatGPT or another assistant that supports MCP connectors, it can look up your legislators, read
          campaigns and help you write. You always send the message yourself.
        </p>

        <section className="mt-10" aria-labelledby="connect">
          <h2 id="connect" className="font-display text-2xl font-semibold">Connect it</h2>
          <p className="mt-2 text-body">
            In your assistant's settings, find <strong className="text-ink">Connectors</strong> (sometimes called MCP servers or
            apps) and add a custom one with this address. No account or sign-in is needed.
          </p>
          <CopyField value={loaderData.url} />
          <p className="mt-4 text-body">Then try asking: “Help me write to my representative about school counselor funding.”</p>
        </section>

        <section className="mt-10" aria-labelledby="safe">
          <h2 id="safe" className="font-display text-2xl font-semibold">Nothing is sent without you</h2>
          <ul className="mt-3 list-disc space-y-2 pl-5 text-body">
            <li>Your assistant can only prepare a message. We email you a link, and the message goes out only after you open it, read it and press Send.</li>
            <li>Each link works once and expires after 24 hours. If you didn't ask for it, ignore the email and nothing happens.</li>
            <li>We limit how many messages can be prepared per email address and per connection, so nobody can use an assistant to flood Congress.</li>
            <li>
              Your assistant sees what you tell it. We use your details only to deliver your message: your address is checked with our
              address-verification provider, the confirmation link goes through our email provider, and and your message and contact details go to
              the offices you write to through Action Network's delivery service. See our{" "}
              <Link to="/privacy">privacy policy</Link> for the full list.
            </li>
          </ul>
        </section>

        <section className="mt-10" aria-labelledby="tools">
          <h2 id="tools" className="font-display text-2xl font-semibold">What your assistant can do</h2>
          <dl className="mt-3 flex flex-col gap-3">
            {TOOLS.map(([name, text]) => (
              <div key={name}>
                <dt className="font-mono text-[15px] text-ink">{name}</dt>
                <dd className="text-body">{text}</dd>
              </div>
            ))}
          </dl>
        </section>

        <section className="mt-10" aria-labelledby="noconnect">
          <h2 id="noconnect" className="font-display text-2xl font-semibold">Assistant without connectors?</h2>
          <p className="mt-2 text-body">
            <Link to="/">Start writing here</Link> and open “Use your own AI” under the message box. It gives you a prompt to paste
            into any assistant, which interviews you so the message stays in your words.
          </p>
        </section>
      </main>
    </Page>
  );
}
