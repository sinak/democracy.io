import { describe, expect, it } from "vitest";
import type { Breadcrumb, ErrorEvent } from "@sentry/browser";
import { cleanUrl, sanitizeBreadcrumb, sanitizeEvent, scrubErrorText, SENTRY_TUNNEL_PATH } from "../app/lib/error-privacy";
import { envelopeTarget, forwardEnvelope, MAX_ENVELOPE_BYTES, parseDsn } from "../app/lib/sentry-tunnel.server";

const DSN = "https://abc123@o9731.ingest.us.sentry.io/4512581983207424";

describe("scrubErrorText", () => {
  it("removes personal details and typed text but keeps identifiers", () => {
    const out = scrubErrorText("Cannot read properties of undefined (reading 'map') for jane@example.com at 123 Main St, 94110: \"please fix my street\"");
    expect(out).toContain("(reading 'map')");
    expect(out).not.toMatch(/jane|Main St|94110|please fix/);
  });
});

describe("cleanUrl", () => {
  it("turns our pages into route templates without query strings", () => {
    expect(cleanUrl("https://democracy.io/u/jane-doe?x=1#y")).toBe("https://democracy.io/u/[handle]");
    expect(cleanUrl("/sent?r=signed-receipt")).toBe("/sent");
    expect(cleanUrl("/c/my-private-draft/edit")).toBe("/c/[campaign]/edit");
  });
  it("keeps only the host and path of other sites", () => {
    expect(cleanUrl("https://us-street.api.smarty.com/street-address?street=123+Main+St&zipcode=94110")).toBe("https://us-street.api.smarty.com/street-address");
  });
  it("never passes through other schemes", () => {
    expect(cleanUrl("data:text/plain,hello")).toBe("data:[other]");
  });
});

describe("sanitizeBreadcrumb", () => {
  it("drops console output and our own Sentry requests", () => {
    expect(sanitizeBreadcrumb({ category: "console", message: "address: 123 Main St" })).toBeNull();
    expect(sanitizeBreadcrumb({ category: "fetch", data: { method: "POST", url: `https://democracy.io${SENTRY_TUNNEL_PATH}`, status_code: 200 } })).toBeNull();
  });
  it("keeps only method, cleaned URL and status for requests", () => {
    const b = sanitizeBreadcrumb({ category: "fetch", type: "http", data: { method: "GET", url: "https://us-street.api.smarty.com/street-address?street=1+Elm+St", status_code: 200, request_body: "x" } });
    expect(b?.data).toEqual({ method: "GET", url: "https://us-street.api.smarty.com/street-address", status_code: 200 });
  });
  it("turns page changes into route templates", () => {
    expect(sanitizeBreadcrumb({ category: "navigation", data: { from: "/u/jane", to: "/write?topic=x" } })?.data).toEqual({ from: "/u/[handle]", to: "/write" });
  });
  it("strips attribute values from click selectors", () => {
    const b = sanitizeBreadcrumb({ category: "ui.click", message: 'main > button#send[type="submit"][title="Send to Jane Doe"][alt="x"]' });
    expect(b?.message).toBe('main > button#send[type="submit"][title][alt]');
  });
  it("drops data it doesn't know", () => {
    const b = sanitizeBreadcrumb({ category: "custom", message: "call 415-555-1234", data: { email: "a@b.co" } } as Breadcrumb);
    expect(b?.data).toBeUndefined();
    expect(b?.message).toBe("call [phone]");
  });
});

describe("sanitizeEvent", () => {
  it("leaves nothing about the person", () => {
    const event = sanitizeEvent({
      type: undefined,
      user: { id: "1", email: "a@b.co", ip_address: "1.2.3.4" },
      server_name: "host",
      transaction: "GET /u/jane-doe",
      request: { url: "https://democracy.io/c/secret-draft?token=abc", method: "POST", headers: { "User-Agent": "UA", Cookie: "dio_session=x", Referer: "https://democracy.io/sent?r=x" }, cookies: { a: "b" }, data: "street=1 Elm St", query_string: "token=abc" },
      exception: { values: [{ type: "Error", value: "Bad address 1 Elm St, 94110 for a@b.co", stacktrace: { frames: [{ filename: "https://democracy.io/assets/root-abc.js", vars: { street: "1 Elm St" } }] } }] },
      tags: { route: "/u/jane-doe", source: "server" },
      extra: { body: "Dear Senator" },
      breadcrumbs: [{ category: "console", message: "x" }, { category: "navigation", data: { from: "/", to: "/u/jane" } }],
    } as ErrorEvent);
    expect(event.user).toBeUndefined();
    expect(event.server_name).toBeUndefined();
    expect(event.extra).toBeUndefined();
    expect(event.transaction).toBe("GET /u/[handle]");
    expect(event.request).toEqual({ url: "https://democracy.io/c/[campaign]", method: "POST", headers: { "User-Agent": "UA" } });
    const ex = event.exception!.values![0];
    expect(ex.value).toBe("Bad address [address], [zip] for [email]");
    expect(ex.stacktrace!.frames![0]).toEqual({ filename: "https://democracy.io/assets/root-abc.js" });
    expect(event.tags).toEqual({ route: "/u/[handle]", source: "server" });
    expect(event.breadcrumbs).toEqual([{ category: "navigation", data: { from: "/", to: "/u/[handle]" } }]);
  });
});

describe("Sentry tunnel", () => {
  const envelope = (dsn: string) => `${JSON.stringify({ event_id: "1", dsn })}\n{"type":"event"}\n{}`;
  const bytes = (s: string) => new TextEncoder().encode(s).buffer as ArrayBuffer;

  it("parses DSNs", () => {
    expect(parseDsn(DSN)).toEqual({ host: "o9731.ingest.us.sentry.io", projectId: "4512581983207424", publicKey: "abc123" });
    expect(parseDsn("http://abc@x.io/1")).toBeNull();
    expect(parseDsn(undefined)).toBeNull();
  });

  it("forwards only envelopes for our own project", () => {
    expect(envelopeTarget(envelope(DSN), DSN)).toBe("https://o9731.ingest.us.sentry.io/api/4512581983207424/envelope/");
    expect(envelopeTarget(envelope("https://abc123@evil.example/4512581983207424"), DSN)).toBeNull();
    expect(envelopeTarget(envelope("https://other@o9731.ingest.us.sentry.io/4512581983207424"), DSN)).toBeNull();
    expect(envelopeTarget(envelope("https://abc123@o9731.ingest.us.sentry.io/1"), DSN)).toBeNull();
    expect(envelopeTarget("not json\n{}", DSN)).toBeNull();
    expect(envelopeTarget(envelope(DSN), undefined)).toBeNull();
  });

  it("sends the body and nothing from the visitor's request", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fakeFetch = (async (url: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} });
      return new Response(null, { status: 200 });
    }) as typeof fetch;
    expect(await forwardEnvelope(bytes(envelope(DSN)), DSN, fakeFetch)).toBe(200);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://o9731.ingest.us.sentry.io/api/4512581983207424/envelope/");
    expect(calls[0].init.headers).toEqual({ "Content-Type": "application/x-sentry-envelope" });
  });

  it("refuses foreign or oversized envelopes without calling Sentry", async () => {
    let called = false;
    const fakeFetch = (async () => {
      called = true;
      return new Response(null);
    }) as typeof fetch;
    expect(await forwardEnvelope(bytes(envelope("https://abc123@evil.example/1")), DSN, fakeFetch)).toBe(400);
    expect(await forwardEnvelope(new ArrayBuffer(MAX_ENVELOPE_BYTES + 1), DSN, fakeFetch)).toBe(413);
    expect(called).toBe(false);
  });

  it("passes Sentry's rate limit on so the SDK backs off", async () => {
    const fakeFetch = (async () => new Response(null, { status: 429 })) as typeof fetch;
    expect(await forwardEnvelope(bytes(envelope(DSN)), DSN, fakeFetch)).toBe(429);
  });
});
