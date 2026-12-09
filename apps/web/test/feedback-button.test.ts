// The floating Feedback button's server side: cleaning the technical details a
// browser attaches, putting them in the triage issue, and emailing people once
// the fix for their report is live.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { cleanDetails, saveFeedback } from "../app/lib/feedback.server";
import { emailFixedReports, fixedEmail, triageFeedback } from "../app/lib/triage.server";
import { freshDb } from "./helpers/d1";

let db: D1Database;
let dispose: () => Promise<void>;
beforeAll(async () => ({ db, dispose } = await freshDb()));
afterAll(() => dispose());

const details = {
  page: { path: "/write?zip=94110&street=12+Oak+St", title: "Write to Congress · Democracy.io", seconds_on_site: 42.3, came_from: "/?ref=x" },
  browser: { viewport: [390, 844], screen: [390, 844], pixel_ratio: 3, language: "en-US", online: true, touch: true, dark_mode: false, reduced_motion: false, connection: "4g" },
  errors: ["TypeError: Cannot read properties of undefined (reading 'map')", "Error: lookup failed for jane@example.com"],
  trail: [
    { t: 1.2, type: "page", text: "/write?zip=94110" },
    { t: 9.8, type: "click", text: "button Find my legislators" },
    { t: 10.1, type: "request", text: "POST /write.data?index 500" },
    { t: 11, type: "keystroke", text: "secret typing" },
  ],
  problem_shown: true,
  password: "hunter2",
};

describe("cleanDetails", () => {
  it("keeps known fields, drops the rest, strips query strings and personal details", () => {
    const out = cleanDetails(JSON.stringify(details))!;
    const json = JSON.stringify(out);
    expect(json).not.toMatch(/94110|Oak|jane@example|hunter2|secret typing|password|ref=x/);
    expect(out).toMatchObject({
      page: { path: "/write", came_from: "/", seconds_on_site: 42.3 },
      browser: { viewport: [390, 844], language: "en-US", connection: "4g" },
      problem_shown: true,
    });
    expect(out.trail).toEqual([
      { t: 1.2, type: "page", text: "/write" },
      { t: 9.8, type: "click", text: "button Find my legislators" },
      { t: 10.1, type: "request", text: "POST /write.data 500" },
    ]);
    expect(out.errors).toEqual(["TypeError: Cannot read properties of undefined (reading 'map')", "Error: lookup failed for [email]"]);
  });

  it("refuses junk and oversized input, and trims long trails to fit", () => {
    expect(cleanDetails(null)).toBeNull();
    expect(cleanDetails("not json")).toBeNull();
    expect(cleanDetails("[1,2]")).toBeNull();
    expect(cleanDetails("x".repeat(30_000))).toBeNull();
    expect(cleanDetails(JSON.stringify({ browser: { language: "<script>" } }))).toBeNull();
    const long = { ...details, trail: Array.from({ length: 30 }, (_, i) => ({ t: i, type: "click", text: `button ${"x".repeat(110)} ${i}` })) };
    const out = cleanDetails(JSON.stringify(long))!;
    expect(JSON.stringify(out).length).toBeLessThanOrEqual(12_000);
    expect((out.trail as unknown[]).length).toBe(30);
  });
});

/** An in-memory GitHub Issues API, enough for triage and the fixed emails. */
function fakeGitHub() {
  const issues: Array<{ number: number; title: string; body: string; labels: Array<{ name: string }>; state: "open" | "closed"; state_reason: string | null; closed_at: string | null }> = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const path = url.pathname.replace(/^\/repos\/[^/]+\/[^/]+/, "");
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    if (method === "GET" && path === "") return Response.json({ private: true });
    if (method === "POST" && path === "/issues") {
      issues.push({ number: issues.length + 1, title: body.title, body: body.body, labels: body.labels.map((name: string) => ({ name })), state: "open", state_reason: null, closed_at: null });
      return Response.json({ number: issues.length });
    }
    const m = path.match(/^\/issues\/(\d+)$/);
    if (m) return Response.json(issues[Number(m[1]) - 1]);
    if (method === "GET" && path === "/issues") return Response.json([]);
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
  return { issues, cfg: { token: "t", repo: `sinak/triage-${crypto.randomUUID().slice(0, 8)}`, fetchImpl } };
}

const llm = (category: string) => ({
  llm: { apiKey: "k", model: "m" },
  fetchImpl: (async () =>
    new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ category, title: "Send fails", summary: "Sending fails on the write page.", duplicate_of: null }) } }] }))) as typeof fetch,
});

describe("technical details in the triage issue", () => {
  beforeEach(() => db.prepare("DELETE FROM feedback").run());

  it("adds them, scrubbed, in a collapsed block", async () => {
    const gh = fakeGitHub();
    await saveFeedback(db, { kind: "problem", message: "Sending fails", page: "/write", context: { technical: cleanDetails(JSON.stringify(details))! } });
    const ai = llm("bug");
    await triageFeedback(db, ai.llm, gh.cfg, { fetchImpl: ai.fetchImpl });
    const body = gh.issues[0].body;
    expect(body).toContain("<details><summary>Technical details");
    expect(body).toContain("POST /write.data 500");
    expect(body).not.toMatch(/94110|jane@example/);
  });
});

describe("emailFixedReports", () => {
  beforeEach(() => db.prepare("DELETE FROM feedback").run());
  const HOUR = 3600_000;

  async function filed(gh: ReturnType<typeof fakeGitHub>, email: string | null, category = "bug") {
    await saveFeedback(db, { kind: category === "idea" ? "idea" : "problem", message: "The send button spins forever. See https://evil.example/x", page: "/write", replyEmail: email });
    const ai = llm(category);
    await triageFeedback(db, ai.llm, gh.cfg, { fetchImpl: ai.fetchImpl });
  }

  it("emails once when the issue was closed as completed before the live deploy, then forgets the address", async () => {
    const gh = fakeGitHub();
    await filed(gh, "jane@example.com");
    const sent: Array<{ to: string; subject: string; text: string }> = [];
    const send = async (m: { to: string; subject: string; text: string }) => void sent.push(m);
    const now = Date.now();
    const opts = { siteUrl: "https://democracy.io", send, now };

    // Still open: nothing.
    await emailFixedReports(db, gh.cfg, { ...opts, deployedAt: new Date(now - HOUR).toISOString() });
    expect(sent).toHaveLength(0);

    // Closed as fixed, but the running deploy is older than the fix: wait.
    Object.assign(gh.issues[0], { state: "closed", state_reason: "completed", closed_at: new Date(now - 30 * 60_000).toISOString() });
    await emailFixedReports(db, gh.cfg, { ...opts, deployedAt: new Date(now - HOUR).toISOString() });
    expect(sent).toHaveLength(0);

    // Deployed after the fix, but only just: still rolling out.
    await emailFixedReports(db, gh.cfg, { ...opts, deployedAt: new Date(now - 5 * 60_000).toISOString() });
    expect(sent).toHaveLength(0);

    // Live.
    await emailFixedReports(db, gh.cfg, { ...opts, deployedAt: new Date(now - 20 * 60_000).toISOString() });
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe("jane@example.com");
    expect(sent[0].subject).toBe("The problem you reported on Democracy.io is fixed");
    expect(sent[0].text).toContain("https://democracy.io/write");
    expect(sent[0].text).not.toContain("evil.example");
    const row = await db.prepare("SELECT reply_email, notified_at FROM feedback").first<{ reply_email: string | null; notified_at: string | null }>();
    expect(row).toMatchObject({ reply_email: null });
    expect(row?.notified_at).toBeTruthy();

    // Never twice.
    await emailFixedReports(db, gh.cfg, { ...opts, deployedAt: new Date(now - 20 * 60_000).toISOString() });
    expect(sent).toHaveLength(1);
  });

  it("emails nobody for an issue closed as not planned, and keeps the address for a personal reply", async () => {
    const gh = fakeGitHub();
    await filed(gh, "sam@example.com");
    const now = Date.now();
    Object.assign(gh.issues[0], { state: "closed", state_reason: "not_planned", closed_at: new Date(now - 2 * HOUR).toISOString() });
    const sent: unknown[] = [];
    await emailFixedReports(db, gh.cfg, { siteUrl: "https://democracy.io", send: async (m) => void sent.push(m), now, deployedAt: new Date(now - HOUR).toISOString() });
    expect(sent).toHaveLength(0);
    const row = await db.prepare("SELECT reply_email, notified_at FROM feedback").first<{ reply_email: string | null; notified_at: string | null }>();
    expect(row?.reply_email).toBe("sam@example.com");
    expect(row?.notified_at).toBeTruthy();
  });

  it("does nothing without a deploy time or for reports without an email", async () => {
    const gh = fakeGitHub();
    await filed(gh, null);
    const now = Date.now();
    Object.assign(gh.issues[0], { state: "closed", state_reason: "completed", closed_at: new Date(now - 2 * HOUR).toISOString() });
    const sent: unknown[] = [];
    const send = async (m: unknown) => void sent.push(m);
    expect(await emailFixedReports(db, gh.cfg, { siteUrl: "https://democracy.io", send, now, deployedAt: null })).toEqual({ emailed: 0 });
    expect(await emailFixedReports(db, gh.cfg, { siteUrl: "https://democracy.io", send, now, deployedAt: new Date(now - HOUR).toISOString() })).toEqual({ emailed: 0 });
    expect(sent).toHaveLength(0);
  });

  it("words the email for ideas, and never links the sent page", () => {
    const m = fixedEmail({ created_at: "2026-12-09T10:00:00Z", category: "idea", message: "Dark mode please", page: "/sent", reply_email: "a@b.co" }, "https://democracy.io/");
    expect(m.subject).toBe("Your idea for Democracy.io is live");
    expect(m.text).toContain("On December 9 you wrote");
    expect(m.text).toContain("live now: https://democracy.io\n");
  });
});
