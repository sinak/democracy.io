import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { contentSecurityPolicy, describeViolation, makeNonce } from "../app/lib/csp";
import { fullCopyEmail, linkCopyEmail } from "../app/lib/message-copy";
import { checkHealth } from "../app/lib/health.server";
import { freshDb } from "./helpers/d1";

describe("contentSecurityPolicy", () => {
  it("only runs our scripts, nonced inline scripts and Cloudflare's analytics", () => {
    const csp = contentSecurityPolicy({ nonce: "abc", frameable: false });
    expect(csp).toContain("script-src 'self' 'nonce-abc' https://static.cloudflareinsights.com");
    expect(csp).not.toMatch(/script-src[^;]*unsafe-inline/);
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("base-uri 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("report-uri /api/csp-report");
  });
  it("lets only the embeddable flow be framed", () => {
    expect(contentSecurityPolicy({ nonce: "x", frameable: true })).toContain("frame-ancestors *");
  });
  it("makes a fresh base64 nonce each time", () => {
    const a = makeNonce();
    expect(a).toMatch(/^[A-Za-z0-9+/]{22}==$/);
    expect(makeNonce()).not.toBe(a);
  });
});

describe("describeViolation", () => {
  it("keeps the directive, the blocked host and the page path only", () => {
    expect(
      describeViolation({
        "effective-directive": "script-src-elem",
        "blocked-uri": "https://evil.example.com/x.js?email=a@b.c",
        "document-uri": "https://democracy.io/write?a=secret",
      }),
    ).toEqual({ message: "CSP blocked script-src-elem from evil.example.com", page: "/write" });
  });
  it("drops reports caused by browser extensions", () => {
    expect(describeViolation({ "effective-directive": "script-src", "blocked-uri": "chrome-extension://abc" })).toBeNull();
    expect(describeViolation({ "effective-directive": "script-src", "blocked-uri": "inline", "source-file": "moz-extension://x" })).toBeNull();
  });
  it("names inline violations without quoting anything", () => {
    expect(describeViolation({ "violated-directive": "script-src 'self'", "blocked-uri": "inline" })?.message).toBe("CSP blocked script-src from inline");
  });
  it("ignores junk", () => {
    expect(describeViolation(null)).toBeNull();
    expect(describeViolation({ "blocked-uri": "https://x.com" })).toBeNull();
  });
});

describe("message copy emails", () => {
  const req = { subject: "Fund the library", message: "Please fund it.\n\nThank you.", delivered: ["Sen. A", "Rep. B"] };
  it("gives signed-in senders their full text", () => {
    const m = fullCopyEmail(req);
    expect(m.text).toContain("Please fund it.");
    expect(m.subject).toBe("Your message to Congress: Fund the library");
  });
  it("never puts a guest's words in the email, only a link", () => {
    const m = linkCopyEmail(req, "https://democracy.io/copy?t=tok");
    const all = [m.subject, m.text, ...m.paragraphs, m.footnote ?? ""].join("\n");
    expect(all).not.toContain("Fund the library");
    expect(all).not.toContain("Please fund it");
    expect(m.text).toContain("https://democracy.io/copy?t=tok");
    expect(m.button?.url).toBe("https://democracy.io/copy?t=tok");
  });
});

describe("checkHealth", () => {
  let db: D1Database;
  let dispose: () => Promise<void>;
  beforeAll(async () => ({ db, dispose } = await freshDb()));
  afterAll(() => dispose());

  const relayUp = (async () => new Response("{}", { status: 200 })) as unknown as typeof fetch;
  const relayDown = (async () => new Response("", { status: 502 })) as unknown as typeof fetch;
  const relayUnreachable = (async () => {
    throw new Error("timeout");
  }) as unknown as typeof fetch;

  it("is ok when the database and relay answer", async () => {
    expect(await checkHealth({ db, relayUrl: "https://relay.test", fetchImpl: relayUp })).toEqual({ status: "ok", database: "ok", relay: "ok" });
  });
  it("is degraded when the relay is down or unreachable", async () => {
    expect((await checkHealth({ db, relayUrl: "https://relay.test", fetchImpl: relayDown })).status).toBe("degraded");
    expect((await checkHealth({ db, relayUrl: "https://relay.test/", fetchImpl: relayUnreachable })).relay).toBe("down");
  });
  it("is degraded when the database fails", async () => {
    const broken = { prepare: () => ({ first: async () => { throw new Error("D1 down"); } }) } as unknown as D1Database;
    expect(await checkHealth({ db: broken, relayUrl: "https://relay.test", fetchImpl: relayUp })).toEqual({ status: "degraded", database: "down", relay: "ok" });
  });
});
