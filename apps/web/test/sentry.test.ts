import { describe, expect, it } from "vitest";
import type { Breadcrumb, ErrorEvent } from "@sentry/browser";
import { cleanFrameUrl, cleanUrl, sanitizeBreadcrumb, sanitizeEvent, scrubErrorText, SENTRY_TUNNEL_PATH } from "../app/lib/error-privacy";
import { forwardEnvelope, MAX_ENVELOPE_BYTES, parseDsn, parseEnvelope, readLimited } from "../app/lib/sentry-tunnel.server";
import { sentryOptions } from "../app/lib/sentry.server";

const DSN = "https://abc123@o9731.ingest.us.sentry.io/4512581983207424";

describe("scrubErrorText", () => {
  it("keeps identifiers and error wording", () => {
    expect(scrubErrorText("Cannot read properties of undefined (reading 'map')")).toBe("Cannot read properties of undefined (reading 'map')");
    expect(scrubErrorText("TypeError: x.foo is not a function")).toBe("TypeError: x.foo is not a function");
    expect(scrubErrorText("Minified React error #418; visit https://react.dev/errors/418?args[]=x for the full message")).toBe(
      "Minified React error #418; visit https://react.dev/errors/418 for the full message".replace("https://react.dev/errors/418", "[external]"),
    );
    expect(scrubErrorText("useEffect must not return anything besides a function")).toBe("useEffect must not return … a function");
  });
  it("removes personal details, typed text, names, IPs and private paths", () => {
    const out = scrubErrorText(
      "Bad input for jane@example.com at 123 Main St, 94110: \"please fix\nmy street\" 'Smith' Validation failed for Example Person at 192.0.2.1 on /u/jane-doe and https://democracy.io/auth/verify?token=abc",
    );
    expect(out).not.toMatch(/jane|Main St|94110|please fix|street|Smith|Example|Person|192\.0|token|abc/);
    expect(out).toContain("Validation failed for … at [ip]");
    expect(out).toContain("/u/[handle]");
    expect(out).toContain("https://democracy.io/auth/verify");
  });
  it("keeps only the shape of a message that quotes letter text", () => {
    expect(scrubErrorText("validation failed: please vote against this bill")).toBe("validation failed: please … this …");
    expect(scrubErrorText("TypeError: can't assign to property 'my secret letter text' on 'other secret'")).toBe("TypeError: can't assign to property '…' on '…'");
    expect(scrubErrorText("Invalid value 'I don't support this bill because my family'")).toBe("Invalid value '…'");
    expect(scrubErrorText("bad token=abc123secret")).toBe("bad …");
  });
});

describe("scrubErrorText, names and IPs", () => {
  it("replaces names anywhere, including the first word and runs of them", () => {
    expect(scrubErrorText("Alice is offline")).toBe("… is offline");
    expect(scrubErrorText("Jane Doe failed")).toBe("… failed");
    expect(scrubErrorText("lookup failed (Jane Doe)")).toBe("… failed …");
    expect(scrubErrorText("name=Jane Doe")).toBe("…");
    expect(scrubErrorText("O'Brien can't sign in")).toBe("… can't sign in");
    expect(scrubErrorText("Something went wrong")).toBe("Something went wrong");
    expect(scrubErrorText("TypeError: Failed to fetch")).toBe("TypeError: Failed to fetch");
  });
  it("replaces short-form IPv6 addresses but not times", () => {
    expect(scrubErrorText("Unable to parse 2001:db8::42")).toBe("Unable to parse [ip]");
    expect(scrubErrorText("from 2601:647:4100::1234 and fe80::1 and ::1")).toBe("from [ip] and [ip] and [ip]");
    expect(scrubErrorText("Connection failed from 2601:647:4100::1234.")).toBe("Connection failed from [ip].");
    expect(scrubErrorText("at ::ffff:192.0.2.1")).toBe("at [ip]");
    expect(scrubErrorText("timed out at 12:30:45")).toBe("timed out at 12:30:45");
  });
  it("cleans bracketed paths and IPv6-host URLs", () => {
    expect(scrubErrorText("at [/u/jane-doe] and [/c/my-private-draft]")).toBe("at [/u/[handle]] and [/c/[campaign]]");
    expect(scrubErrorText("GET https://[2001:db8::42]/auth/verify/secretToken#frag failed")).toBe("GET [external] failed");
  });
});

describe("cleanUrl and cleanFrameUrl", () => {
  it("turns our pages into route templates without query strings", () => {
    expect(cleanUrl("https://democracy.io/u/jane-doe?x=1#y")).toBe("https://democracy.io/u/[handle]");
    expect(cleanUrl("/sent?r=signed-receipt")).toBe("/sent");
    expect(cleanUrl("/c/my-private-draft/edit")).toBe("/c/[campaign]/edit");
    expect(cleanUrl("[other]")).toBe("[other]");
  });
  it("keeps only the host of services we call, and nothing of other sites", () => {
    expect(cleanUrl("https://us-street.api.smarty.com/street-address?street=123+Main+St&zipcode=94110")).toBe("https://us-street.api.smarty.com");
    expect(cleanUrl("https://203-0-113-7.nip.io/x")).toBe("[external]");
    expect(cleanUrl("https://alice-smith.example.org/form")).toBe("[external]");
    expect(cleanUrl("https://203-0-113-7.waveform.workers.dev/x")).toBe("[external]");
    expect(cleanUrl("https://pr-214-democracy-io-staging.waveform.workers.dev/u/jane")).toBe("https://pr-214-democracy-io-staging.waveform.workers.dev/u/[handle]");
    expect(cleanUrl("http://example.com:8080/x")).toBe("[external]");
  });
  it("never passes through other schemes or free text", () => {
    expect(cleanUrl("data:text/plain,hello")).toBe("data:[other]");
    expect(cleanUrl("Jane Doe's page")).toBe("[other]");
  });
  it("keeps the Worker's and other built files' names, and only the scheme of local files", () => {
    expect(cleanFrameUrl("/index.js")).toBe("/index.js");
    expect(cleanFrameUrl("index.js")).toBe("index.js");
    expect(cleanFrameUrl("/assets/server-build-Xy.js")).toBe("/assets/server-build-Xy.js");
    expect(cleanFrameUrl("https://democracy.io/embed.js")).toBe("https://democracy.io/embed.js");
    expect(cleanFrameUrl("https://democracy.io/voice-worklet.js")).toBe("https://democracy.io/voice-worklet.js");
    expect(cleanFrameUrl("file:///Users/jane/Desktop/page.html")).toBe("file:[other]");
    expect(cleanFrameUrl("blob:https://democracy.io/1234-5678")).toBe("blob:[other]");
    expect(cleanFrameUrl("eval at foo (https://democracy.io/u/jane)")).toBe("[other]");
    expect(cleanFrameUrl("node:internal/process")).toBe("node:internal/process");
  });
  it("keeps our built files' names for source maps, but not page URLs of inline scripts", () => {
    expect(cleanFrameUrl("https://democracy.io/assets/root-Ab12.js?v=1")).toBe("https://democracy.io/assets/root-Ab12.js");
    expect(cleanFrameUrl("https://democracy.io/auth/verify?token=secret")).toBe("https://democracy.io/auth/verify");
    expect(cleanFrameUrl("https://democracy.io/u/jane")).toBe("https://democracy.io/u/[handle]");
    expect(cleanFrameUrl("<anonymous>")).toBe("<anonymous>");
  });
});

describe("sanitizeBreadcrumb", () => {
  it("drops console output, typing, successful requests and our own Sentry requests", () => {
    expect(sanitizeBreadcrumb({ category: "console", message: "address: 123 Main St" })).toBeNull();
    expect(sanitizeBreadcrumb({ category: "ui.input", message: "input#street" })).toBeNull();
    expect(sanitizeBreadcrumb({ category: "fetch", data: { method: "GET", url: "/api/topics", status_code: 200 } })).toBeNull();
    expect(sanitizeBreadcrumb({ category: "fetch", data: { method: "POST", url: `https://democracy.io${SENTRY_TUNNEL_PATH}`, status_code: 500 } })).toBeNull();
  });
  it("keeps only method, cleaned URL and status for failed requests", () => {
    const b = sanitizeBreadcrumb({ category: "fetch", type: "http", data: { method: "GET", url: "https://us-street.api.smarty.com/street-address?street=1+Elm+St", status_code: 502, request_body: "x" } });
    expect(b?.data).toEqual({ method: "GET", url: "https://us-street.api.smarty.com", status_code: 502 });
  });
  it("turns page changes into route templates", () => {
    expect(sanitizeBreadcrumb({ category: "navigation", data: { from: "/u/jane", to: "/write?topic=x" } })?.data).toEqual({ from: "/u/[handle]", to: "/write" });
  });
  it("keeps only element names and ids without numbers for clicks", () => {
    const b = sanitizeBreadcrumb({ category: "ui.click", message: 'body > main.flex > form#f > input#ans-1234[aria-label="a]b"] > button#send.btn[type="submit"][title="Send to Jane Doe"]' });
    expect(b?.message).toBe("main > form#f > input > button#send");
  });
  it("never takes an id out of an attribute, and copes with huge selectors quickly", () => {
    expect(sanitizeBreadcrumb({ category: "ui.click", message: 'li > button[aria-label="Remove #Jane"]' })?.message).toBe("li > button");
    const start = Date.now();
    sanitizeBreadcrumb({ category: "ui.click", message: `${" ".repeat(250_000)}x` });
    expect(Date.now() - start).toBeLessThan(200);
  });
  it("survives malformed breadcrumbs", () => {
    expect(sanitizeBreadcrumb(null)).toBeNull();
    expect(sanitizeBreadcrumb(1)).toBeNull();
    expect(sanitizeBreadcrumb({ category: { x: 1 }, data: 5, message: 7 })).toEqual({});
  });
  it("drops data it doesn't know", () => {
    const b = sanitizeBreadcrumb({ category: "custom", message: "call 415-555-1234", data: { email: "a@b.co" } } as Breadcrumb);
    expect(b?.data).toBeUndefined();
    expect(b?.message).toBe("call [phone]");
  });
});

describe("sanitizeEvent", () => {
  const dirty = () =>
    ({
      type: undefined,
      user: { id: "1", email: "a@b.co", ip_address: "1.2.3.4" },
      server_name: "host",
      transaction: "GET /u/jane-doe",
      request: { url: "https://democracy.io/c/secret-draft?token=abc", method: "POST", headers: { "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Safari/605.1.15 contact jane@example.com", Cookie: "dio_session=x", Referer: "https://democracy.io/sent?r=x" }, cookies: { a: "b" }, data: "street=1 Elm St", query_string: "token=abc" },
      exception: {
        values: [
          {
            type: "Error",
            value: "Bad address 1 Elm St, 94110 for a@b.co",
            mechanism: { type: "generic", handled: true, data: { body: "Dear Senator" } },
            module: "/Users/jane/app",
            stacktrace: {
              frames: [
                { filename: "https://democracy.io/assets/root-abc.js", vars: { street: "1 Elm St" }, context_line: "const street = '1 Elm St'" },
                { filename: "https://democracy.io/auth/verify?token=secret", abs_path: "https://democracy.io/auth/verify?token=secret" },
              ],
            },
          },
        ],
      },
      debug_meta: {
        images: [
          { type: "sourcemap", code_file: "https://democracy.io/u/jane?x=1", debug_id: "d" },
          { type: "sourcemap", code_file: "/index.js", debug_id: "0f3c2a4e-1b2c-4d5e-8f90-1a2b3c4d5e6f" },
        ],
      },
      threads: { values: [{ stacktrace: { frames: [{ filename: "x", vars: { a: 1 } }] } }] },
      spans: [{ description: "GET https://x/?street=1" }],
      measurements: { lcp: { value: 1 } },
      fingerprint: ["jane@example.com"],
      environment: "production",
      release: "abc123",
      contexts: { culture: { timezone: "America/Los_Angeles" }, trace: { trace_id: "t", span_id: "s", data: { x: 1 } }, cloud_resource: { "cloud.provider": "cloudflare" } },
      tags: { route: "/u/jane-doe", source: "server", email: "a@b.co" },
      extra: { body: "Dear Senator" },
      breadcrumbs: [{ category: "console", message: "x" }, { category: "navigation", data: { from: "/", to: "/u/jane" } }],
    }) as unknown as ErrorEvent;

  it("leaves nothing about the person", () => {
    const event = sanitizeEvent(dirty());
    expect(event.user).toBeUndefined();
    expect(event.server_name).toBeUndefined();
    expect(event.extra).toBeUndefined();
    expect(event.transaction).toBe("GET /u/[handle]");
    expect(event.request).toEqual({ url: "https://democracy.io/c/[campaign]", method: "POST" });
    const ex = event.exception!.values![0];
    expect(ex).toMatchObject({ type: "Error", mechanism: { type: "generic", handled: true } });
    expect(ex.mechanism!.data).toBeUndefined();
    expect(ex.module).toBeUndefined();
    expect(ex.value).toBe("Bad address [address], [zip] for [email]");
    expect(ex.stacktrace!.frames![0]).toEqual({ filename: "https://democracy.io/assets/root-abc.js" });
    expect(ex.stacktrace!.frames![1]).toEqual({ filename: "https://democracy.io/auth/verify", abs_path: "https://democracy.io/auth/verify" });
    // A malformed debug id is dropped; the Worker's index.js keeps its name, so its source map matches.
    expect(event.debug_meta!.images).toEqual([{ type: "sourcemap", code_file: "/index.js", debug_id: "0f3c2a4e-1b2c-4d5e-8f90-1a2b3c4d5e6f" }]);
    // The trace ids here are malformed, so dropped; the browser comes from the User-Agent, which isn't sent.
    expect(event.contexts).toEqual({ cloud_resource: { "cloud.provider": "cloudflare" }, browser: { name: "Safari", version: "18.2" }, os: { name: "Mac OS X", version: "10.15" } });
    expect(event.tags).toEqual({ route: "/u/[handle]", source: "server" });
    for (const k of ["threads", "spans", "measurements", "fingerprint", "type"]) expect(event).not.toHaveProperty(k);
    expect(JSON.stringify(event)).not.toMatch(/jane|Senator|Elm|a@b/);
    expect(event.breadcrumbs).toEqual([{ category: "navigation", data: { from: "/", to: "/u/[handle]" } }]);
  });

  it("never throws on malformed events", () => {
    for (const bad of [{ breadcrumbs: 1 }, { exception: { values: [null, 1, "x"] } }, { exception: 5 }, { request: 1 }, { contexts: [] }, { debug_meta: { images: [null] } }, { tags: null }, { breadcrumbs: { values: [null] } }]) {
      expect(() => sanitizeEvent(bad as unknown as ErrorEvent)).not.toThrow();
    }
  });

  it("gives the same result when run twice (browser, then the tunnel)", () => {
    const once = sanitizeEvent(dirty());
    expect(sanitizeEvent(structuredClone(once))).toEqual(once);
  });
});

describe("sentryOptions", () => {
  it("is a switched-off client that drops everything when Sentry should be off", () => {
    // Tests run in dev mode, like `npm run dev`: a DSN in the variables must not turn it on.
    for (const env of [{ SENTRY_DSN: DSN, SENTRY_ENVIRONMENT: "production" }, {}]) {
      const o = sentryOptions(env);
      expect(o.enabled).toBe(false);
      expect(o.dsn).toBe("");
      expect(o.beforeSend!({ type: undefined } as ErrorEvent, {})).toBeNull();
      expect(o.dataCollection?.userInfo).toBe(false);
      expect(o.tracePropagationTargets).toEqual([]);
    }
  });
  it("turns on in dev only with SENTRY_DEV=1, as development", () => {
    const o = sentryOptions({ SENTRY_DSN: DSN, SENTRY_DEV: "1" });
    expect(o.enabled).not.toBe(false);
    expect(o.environment).toBe("development");
  });
});

describe("Sentry tunnel", () => {
  const enc = (s: string) => new TextEncoder().encode(s);
  const envelope = (dsn: string, ...items: string[]) => enc([JSON.stringify({ event_id: "0123456789abcdef0123456789abcdef", dsn, sdk: { name: "sentry.javascript.browser", version: "11.26.0" }, trace: { transaction: "/u/jane" } }), ...items].join("\n"));
  const eventItem = (e: object) => `${JSON.stringify({ type: "event" })}\n${JSON.stringify(e)}`;

  it("parses DSNs", () => {
    expect(parseDsn(DSN)).toEqual({ host: "o9731.ingest.us.sentry.io", projectId: "4512581983207424", publicKey: "abc123" });
    expect(parseDsn("http://abc@x.io/1")).toBeNull();
    expect(parseDsn(undefined)).toBeNull();
  });

  it("accepts only envelopes for our own project", () => {
    const item = eventItem({ message: "x" });
    expect(parseEnvelope(envelope(DSN, item), DSN).ok).toBe(true);
    expect(parseEnvelope(envelope("https://abc123@evil.example/4512581983207424", item), DSN)).toEqual({ ok: false, status: 400 });
    expect(parseEnvelope(envelope("https://other@o9731.ingest.us.sentry.io/4512581983207424", item), DSN)).toEqual({ ok: false, status: 400 });
    expect(parseEnvelope(enc("not json\n{}"), DSN)).toEqual({ ok: false, status: 400 });
    expect(parseEnvelope(envelope(DSN, item), undefined)).toEqual({ ok: false, status: 404 });
  });

  it("skips payloads that aren't error events, whatever their item header says", () => {
    expect(parseEnvelope(envelope(DSN, eventItem({ type: "transaction", message: "x" })), DSN)).toEqual({ ok: false, status: 200 });
    expect(parseEnvelope(envelope(DSN, eventItem({ type: "feedback", message: "x" })), DSN)).toEqual({ ok: false, status: 200 });
    expect(parseEnvelope(envelope(DSN, eventItem({ spans: [] })), DSN)).toEqual({ ok: false, status: 200 });
  });

  it("answers 400, never throws, on malformed input", () => {
    expect(parseEnvelope(enc(`null
{}`), DSN)).toEqual({ ok: false, status: 400 });
    expect(parseEnvelope(envelope(DSN, `null
{}`), DSN)).toEqual({ ok: false, status: 400 });
    expect(() => parseEnvelope(envelope(DSN, eventItem({ message: "x", breadcrumbs: 1, exception: { values: [null] } })), DSN)).not.toThrow();
  });

  it("keeps only the error event, cleaned, and drops other items", () => {
    const replay = `${JSON.stringify({ type: "replay_recording", length: 5 })}\nAB\nCD`;
    const attachment = `${JSON.stringify({ type: "attachment" })}\nsecret file`;
    const p = parseEnvelope(envelope(DSN, replay, attachment, eventItem({ message: "for jane@example.com", user: { email: "a@b.co" } })), DSN);
    expect(p.ok && p.event).toEqual({ message: "for [email]" });
  });

  it("answers 200 and sends nothing when there's no event (sessions, client reports)", () => {
    expect(parseEnvelope(envelope(DSN, `${JSON.stringify({ type: "session" })}\n{}`), DSN)).toEqual({ ok: false, status: 200 });
  });

  it("refuses envelopes with too many items", () => {
    const many = Array.from({ length: 11 }, () => `${JSON.stringify({ type: "client_report" })}\n{}`);
    expect(parseEnvelope(envelope(DSN, ...many), DSN)).toEqual({ ok: false, status: 400 });
  });

  it("sends a fresh envelope with the cleaned event and no trace data", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fakeFetch = (async (url: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} });
      return new Response(null, { status: 200 });
    }) as typeof fetch;
    const res = await forwardEnvelope(
      envelope(DSN, eventItem({ message: "x", environment: "production", release: "forged", request: { url: "https://democracy.io/u/jane?x=1" } })),
      { dsn: DSN, environment: "staging", release: "abc123" },
      fakeFetch,
    );
    expect(res.status).toBe(200);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://o9731.ingest.us.sentry.io/api/4512581983207424/envelope/");
    expect(calls[0].init.headers).toEqual({ "Content-Type": "application/x-sentry-envelope" });
    const [h, item, payload] = String(calls[0].init.body).split("\n");
    expect(JSON.parse(h)).toMatchObject({ event_id: "0123456789abcdef0123456789abcdef", dsn: DSN, sdk: { name: "sentry.javascript.browser", version: "11.26.0" } });
    expect(JSON.parse(h).trace).toBeUndefined();
    expect(JSON.parse(item)).toEqual({ type: "event" });
    // Environment and release are ours, not the sender's.
    expect(JSON.parse(payload)).toEqual({ message: "…", environment: "staging", release: "abc123", request: { url: "https://democracy.io/u/[handle]" } });
  });

  it("counts against the site-wide limit only for real error events, and never forwards sender metadata", async () => {
    let asked = 0;
    let sent = "";
    const fakeFetch = (async (_u: RequestInfo | URL, init?: RequestInit) => {
      sent = String(init?.body);
      return new Response(null, { status: 200 });
    }) as typeof fetch;
    const allow = async () => (asked++, false);
    expect((await forwardEnvelope(enc("junk"), { dsn: DSN }, fakeFetch, allow)).status).toBe(400);
    expect((await forwardEnvelope(envelope(DSN, eventItem({ type: "transaction" })), { dsn: DSN }, fakeFetch, allow)).status).toBe(200);
    expect(asked).toBe(0);
    expect((await forwardEnvelope(envelope(DSN, eventItem({ message: "x" })), { dsn: DSN }, fakeFetch, allow)).status).toBe(429);
    expect(asked).toBe(1);
    const forged = enc(
      [
        JSON.stringify({ dsn: DSN, sdk: { name: "jane@example.com", version: "1" } }),
        eventItem({
          message: "x",
          sdk: { name: "jane@example.com", version: "Jane Doe" },
          contexts: { browser: { name: "Jane Doe", version: "1" }, os: { name: "jane@example.com" } },
          exception: { values: [{ type: "Error", value: "x", stacktrace: { frames: [{ function: "jane@example.com", filename: "/index.js" }] } }] },
        }),
      ].join("\n"),
    );
    expect((await forwardEnvelope(forged, { dsn: DSN }, fakeFetch)).status).toBe(200);
    expect(sent).not.toMatch(/jane|Jane/);
  });

  it("refuses foreign or oversized envelopes without calling Sentry", async () => {
    let called = false;
    const fakeFetch = (async () => {
      called = true;
      return new Response(null);
    }) as typeof fetch;
    expect((await forwardEnvelope(envelope("https://abc123@evil.example/1", eventItem({ message: "x" })), { dsn: DSN }, fakeFetch)).status).toBe(400);
    expect((await forwardEnvelope(new Uint8Array(MAX_ENVELOPE_BYTES + 1), { dsn: DSN }, fakeFetch)).status).toBe(413);
    expect(called).toBe(false);
  });

  it("passes Sentry's rate limits on so the SDK backs off", async () => {
    const fakeFetch = (async () => new Response(null, { status: 429, headers: { "Retry-After": "60", "X-Sentry-Rate-Limits": "60:error:organization", "Set-Cookie": "x=y" } })) as typeof fetch;
    expect(await forwardEnvelope(envelope(DSN, eventItem({ message: "x" })), { dsn: DSN }, fakeFetch)).toEqual({ status: 429, headers: { "Retry-After": "60", "X-Sentry-Rate-Limits": "60:error:organization" } });
  });

  it("stops reading a body as soon as it's too big, with or without Content-Length", async () => {
    let pulled = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(c) {
        pulled++;
        c.enqueue(new Uint8Array(64 * 1024));
      },
    });
    expect(await readLimited(endless, MAX_ENVELOPE_BYTES)).toBeNull();
    expect(pulled).toBeLessThan(10);
    expect(await readLimited(new Response("hello").body, MAX_ENVELOPE_BYTES)).toEqual(enc("hello"));
  });
});
