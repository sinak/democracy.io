import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { contentSecurityPolicy, describeViolation, makeNonce, privateCacheControl } from "../app/lib/csp";
import { fullCopyEmail, linkCopyEmail } from "../app/lib/message-copy";
import { cachedHealth, checkHealth, resetHealthCache } from "../app/lib/health.server";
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
  const site = "https://democracy.io";
  it("keeps the directive, the blocked host and the page's route template only", () => {
    expect(
      describeViolation(
        {
          "effective-directive": "script-src-elem",
          "blocked-uri": "https://evil.example.com/x.js?email=a@b.c",
          "document-uri": "https://democracy.io/write?a=secret",
        },
        site,
      ),
    ).toEqual({ message: "CSP blocked script-src-elem from evil.example.com", page: "/write" });
  });
  it("never keeps a handle or a draft's slug", () => {
    expect(describeViolation({ "effective-directive": "img-src", "blocked-uri": "data", "document-uri": "https://democracy.io/u/jane-doe" }, site)?.page).toBe("/u/[handle]");
    expect(describeViolation({ "effective-directive": "img-src", "blocked-uri": "data", "document-uri": "https://democracy.io/c/secret-draft/edit" }, site)?.page).toBe("/c/[campaign]/edit");
  });
  it("drops reports caused by browser extensions", () => {
    const doc = "https://democracy.io/";
    expect(describeViolation({ "effective-directive": "script-src", "blocked-uri": "chrome-extension://abc", "document-uri": doc }, site)).toBeNull();
    expect(describeViolation({ "effective-directive": "script-src", "blocked-uri": "inline", "source-file": "moz-extension://x", "document-uri": doc }, site)).toBeNull();
    expect(describeViolation({ "effective-directive": "script-src", "blocked-uri": "webkit-masked-url://hidden/", "document-uri": doc }, site)).toBeNull();
  });
  it("names inline violations without quoting anything", () => {
    expect(describeViolation({ "violated-directive": "script-src 'self'", "blocked-uri": "inline", "document-uri": "https://democracy.io/" }, site)?.message).toBe(
      "CSP blocked script-src from inline",
    );
  });
  it("ignores junk, made-up directives and other sites' pages", () => {
    expect(describeViolation(null, site)).toBeNull();
    expect(describeViolation({ "blocked-uri": "https://x.com", "document-uri": "https://democracy.io/" }, site)).toBeNull();
    expect(describeViolation({ "effective-directive": "Buy cheap pills", "blocked-uri": "inline", "document-uri": "https://democracy.io/" }, site)).toBeNull();
    expect(describeViolation({ "effective-directive": "script-src", "blocked-uri": "inline", "document-uri": "https://other.example/" }, site)).toBeNull();
  });
});

describe("privateCacheControl", () => {
  it("keeps a browser's max-age but no shared caching", () => {
    expect(privateCacheControl("public, max-age=300, s-maxage=3600, stale-while-revalidate=86400")).toBe("private, max-age=300");
    expect(privateCacheControl("public, max-age=3600, s-maxage=86400")).toBe("private, max-age=3600");
    expect(privateCacheControl("no-store")).toBe("private, no-store");
  });
});

describe("message copy emails", () => {
  const req = {
    subject: "Fund the library",
    message: "Please fund it.\n\nThank you.",
    recipients: ["Senator A", "Representative B"],
    greeting: "Dear Senator A,",
    signer: { firstName: "First", lastName: "Last" },
    place: "City, IL",
  };
  it("gives signed-in senders their full text", () => {
    const m = fullCopyEmail(req);
    expect(m.text).toContain("Dear Senator A,\n\nPlease fund it.\n\nThank you.\nFirst Last\nCity, IL");
    expect(m.text).toContain("Representative B");
    expect(m.text).toContain("their own greeting");
    expect(m.subject).toBe("Your message to Congress: Fund the library");
  });
  it("keeps delivered offices in a mixed copy and gives the unconfirmed office its own note", () => {
    const mail = fullCopyEmail({
      ...req, recipients: ["Senator A", "Senator C", "Representative B"], unconfirmed: [{ name: "Senator C" }],
    });
    expect(mail.text).toContain("Representative B gets the same letter");
    expect(mail.text).toContain("Senator C — We tried to send it");
    expect(mail.text).toContain("call the Capitol switchboard at (202) 224-3121.");
    expect(mail.text).not.toContain("tel:");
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
    expect(await checkHealth({ db, relayUrl: "https://relay.test", fetchImpl: relayUp })).toEqual({ status: "ok", database: "ok", relay: "ok", sender: "not configured" });
  });
  it("is degraded when the relay is down or unreachable", async () => {
    expect((await checkHealth({ db, relayUrl: "https://relay.test", fetchImpl: relayDown })).status).toBe("degraded");
    expect((await checkHealth({ db, relayUrl: "https://relay.test/", fetchImpl: relayUnreachable })).relay).toBe("down");
  });
  it("is degraded without a relay to deliver through", async () => {
    expect(await checkHealth({ db, fetchImpl: relayUp })).toEqual({ status: "degraded", database: "ok", relay: "not configured", sender: "not configured" });
  });
  it("reuses one answer for a few seconds", async () => {
    resetHealthCache();
    let calls = 0;
    const counting = (async () => {
      calls++;
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch;
    await cachedHealth({ db, relayUrl: "https://relay.test", fetchImpl: counting }, 1_000);
    await cachedHealth({ db, relayUrl: "https://relay.test", fetchImpl: counting }, 5_000);
    expect(calls).toBe(1);
    await cachedHealth({ db, relayUrl: "https://relay.test", fetchImpl: counting }, 20_000);
    expect(calls).toBe(2);
  });
  it("is degraded when the database fails", async () => {
    const broken = { prepare: () => ({ first: async () => { throw new Error("D1 down"); } }) } as unknown as D1Database;
    expect(await checkHealth({ db: broken, relayUrl: "https://relay.test", fetchImpl: relayUp })).toEqual({ status: "degraded", database: "down", relay: "ok", sender: "not configured" });
  });
});
