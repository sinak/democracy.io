import { useState } from "react";
import { data, Form, Link, useNavigation } from "react-router";
import type { Route } from "./+types/feedback";
import { ErrorList, Page, buttonPrimary, inputClass, labelClass } from "~/components/site";
import { env } from "~/lib/config.server";
import { getUser } from "~/lib/auth.server";
import { hashIp } from "~/lib/crypto.server";
import { clientIp } from "~/lib/flow.server";
import { hit } from "~/lib/rate-limit.server";
import { cleanDetails, safePage, saveFeedback, validateFeedback } from "~/lib/feedback.server";
import { FEEDBACK_KINDS, MAX_FEEDBACK, type FeedbackKind } from "~/lib/constants";

export function meta() {
  return [{ title: "Report a problem or suggest an idea · Democracy.io" }, { name: "robots", content: "noindex" }];
}

const BIOGUIDE = /^[A-Z]\d{6}$/;

/** Context a page can attach through the link, e.g. ?offices=S001150,P000197 from a failed send. */
function contextFrom(params: URLSearchParams): Record<string, unknown> {
  const offices = (params.get("offices") ?? "").split(",").filter((o) => BIOGUIDE.test(o)).slice(0, 5);
  return offices.length ? { failedOffices: offices } : {};
}

export async function loader({ request }: Route.LoaderArgs) {
  const url = new URL(request.url);
  const kind = url.searchParams.get("kind");
  return {
    kind: FEEDBACK_KINDS.includes(kind as FeedbackKind) ? (kind as FeedbackKind) : null,
    from: safePage(url.searchParams.get("from")),
    offices: (contextFrom(url.searchParams).failedOffices as string[] | undefined) ?? [],
  };
}

const MAX_BODY = 64_000;

/** The form, read with a hard byte cap (a request without Content-Length could otherwise be any size). Null if too big. */
async function readForm(request: Request): Promise<FormData | null> {
  if (Number(request.headers.get("Content-Length") ?? 0) > MAX_BODY || !request.body) return request.body ? null : new FormData();
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  const body = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    body.set(c, at);
    at += c.byteLength;
  }
  return new Response(body, { headers: { "Content-Type": request.headers.get("Content-Type") ?? "" } }).formData();
}

export async function action({ request }: Route.ActionArgs) {
  // The rate limit comes first, before the body is read.
  const ip = await hashIp(env.IP_SALT ?? "", clientIp(request));
  if (!(await hit(env.DB, ip ? `feedback:${ip}` : "feedback:no-ip", { limit: ip ? 10 : 50, windowSeconds: 3600 })).ok) {
    return data({ sent: false as const, errors: ["You've sent a lot of feedback this hour. Please try again later."], values: null }, { status: 429 });
  }
  const form = await readForm(request).catch(() => null);
  if (!form) return data({ sent: false as const, errors: ["That's too long to send. Please shorten it."], values: null }, { status: 413 });
  const input = {
    kind: String(form.get("kind") ?? ""),
    message: String(form.get("message") ?? ""),
    page: String(form.get("from") ?? "") || null,
    replyEmail: String(form.get("email") ?? "").trim() || null,
  };
  const errors = validateFeedback(input);
  const values = { ...input, kind: FEEDBACK_KINDS.includes(input.kind as FeedbackKind) ? (input.kind as FeedbackKind) : null, message: input.message.slice(0, MAX_FEEDBACK) };
  if (errors.length) return data({ sent: false as const, errors, values }, { status: 400 });
  const user = await getUser(env.DB, request).catch(() => null);
  try {
    await saveFeedback(env.DB, {
      ...input,
      userId: user?.id ?? null,
      ipHash: ip,
      userAgent: request.headers.get("User-Agent"),
      context: {
        ...contextFrom(new URLSearchParams(String(form.get("context") ?? ""))),
        // From the floating Feedback button, when "Include technical details" is on.
        ...(() => {
          const technical = cleanDetails(form.get("details"));
          if (!technical) return {};
          const offices = technical.failed_offices as string[] | undefined;
          return offices?.length ? { technical, failedOffices: offices } : { technical };
        })(),
      },
      // Both forms say "we'll email you when it's fixed" for problems and ideas.
      notifyWhenFixed: true,
      // Bots fill every field; people never see this one. Kept (as spam) rather than dropped, in case autofill filled it.
      spam: Boolean(String(form.get("dio_extra_field") ?? "")),
    });
  } catch {
    return data({ sent: false as const, errors: ["We couldn't save that just now. Please try again in a minute."], values }, { status: 503 });
  }
  return { sent: true as const, kind: input.kind as FeedbackKind };
}

const KINDS: Array<{ value: FeedbackKind; label: string; hint: string }> = [
  { value: "problem", label: "Something isn't working", hint: "An error, a page that won't load, a message that didn't send" },
  { value: "idea", label: "I have an idea", hint: "A feature, a change, or something that confused you" },
  { value: "other", label: "Something else", hint: "Anything else about Democracy.io" },
];

const PROMPTS: Record<FeedbackKind, { label: string; placeholder: string }> = {
  problem: { label: "What happened?", placeholder: "What were you trying to do, what went wrong, and what did you expect?" },
  idea: { label: "What's your idea?", placeholder: "What would make Democracy.io better for you?" },
  other: { label: "Your message", placeholder: "What would you like us to know?" },
};

export default function Feedback({ loaderData, actionData }: Route.ComponentProps) {
  const nav = useNavigation();
  const values = actionData && !actionData.sent ? actionData.values : null;
  const [kind, setKind] = useState<FeedbackKind | null>(values?.kind ?? loaderData.kind);
  const prompt = PROMPTS[kind ?? "other"];

  if (actionData?.sent) {
    return (
      <Page>
        <main className="mx-auto flex max-w-[560px] flex-col gap-4 px-6 pt-14 pb-20">
          <div role="status" className="flex flex-col gap-3">
            <h1 className="font-display text-4xl font-bold">Thank you.</h1>
            <p className="text-lg text-body">
              {actionData.kind === "problem"
                ? "Thanks for telling us. We'll look into it."
                : actionData.kind === "idea"
                  ? "Every idea gets read. Small improvements are often built within a few days; bigger ones are weighed against what's already planned."
                  : "Thanks for taking the time."}
            </p>
          </div>
          <p className="flex flex-wrap gap-x-5 gap-y-2">
            {loaderData.from && loaderData.from !== "/sent" && <Link to={loaderData.from}>Back to where you were</Link>}
            <Link to="/">Write to Congress</Link>
          </p>
        </main>
      </Page>
    );
  }

  return (
    <Page>
      <main className="mx-auto flex max-w-[560px] flex-col gap-6 px-6 pt-14 pb-20">
        <div>
          <h1 className="font-display text-4xl font-bold">Help us improve Democracy.io</h1>
          <p className="mt-3 text-[17px] text-body">Tell us about a problem or suggest an idea.</p>
        </div>
        {loaderData.offices.length > 0 && (
          <p className="rounded-lg bg-sand px-4 py-3 text-[15px] text-body">
            We'll include which offices didn't accept your message. Your letter itself isn't attached.
          </p>
        )}
        <Form method="post" className="flex flex-col gap-5">
          <ErrorList errors={actionData && !actionData.sent ? actionData.errors : null} />
          <input type="hidden" name="from" value={loaderData.from ?? ""} />
          <input type="hidden" name="context" value={loaderData.offices.length ? `offices=${loaderData.offices.join(",")}` : ""} />
          <div aria-hidden="true" className="absolute -left-[9999px]">
            <label>
              Leave this empty
              <input name="dio_extra_field" tabIndex={-1} autoComplete="off" />
            </label>
          </div>
          <fieldset className="flex flex-col gap-2.5">
            <legend className="mb-2 text-sm font-medium">What's this about?</legend>
            {KINDS.map((k) => (
              <label
                key={k.value}
                className={`flex cursor-pointer gap-3 rounded-lg border p-3.5 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-ink ${kind === k.value ? "border-ink bg-sand" : "border-field"}`}
              >
                <input type="radio" name="kind" value={k.value} required checked={kind === k.value} onChange={() => setKind(k.value)} className="mt-1 accent-[#D23C0E]" />
                <span className="flex flex-col">
                  <span className="font-semibold">{k.label}</span>
                  <span className="text-sm text-muted">{k.hint}</span>
                </span>
              </label>
            ))}
          </fieldset>
          <label className={labelClass}>
            {prompt.label}
            <textarea
              name="message"
              required
              minLength={5}
              maxLength={MAX_FEEDBACK}
              rows={6}
              defaultValue={values?.message}
              placeholder={prompt.placeholder}
              className={inputClass}
            />
            <span className="font-normal text-muted">Please leave out personal details, and don't paste your letter to Congress.</span>
          </label>
          <label className={labelClass}>
            <span>
              Email{" "}
              <span className="font-normal text-muted">
                {kind === "problem" ? "(optional: for a reply, or to hear if we fix it)" : kind === "idea" ? "(optional: for a reply, or to hear if we build it)" : "(optional, only if you'd like a reply)"}
              </span>
            </span>
            <input name="email" type="email" autoComplete="email" defaultValue={values?.replyEmail ?? ""} className={inputClass} />
          </label>
          <button className={buttonPrimary} disabled={nav.state === "submitting"}>
            {nav.state === "submitting" ? "Sending…" : "Send feedback"}
          </button>
          <p className="text-sm text-muted">
            Your email is only used to reply to you or to tell you it's fixed. An AI model (through OpenRouter, which doesn't keep it) sorts feedback and writes the summary our developers and AI tools work from, without personal details. See our{" "}
            <Link to="/privacy">privacy policy</Link>.
          </p>
        </Form>
      </main>
    </Page>
  );
}
