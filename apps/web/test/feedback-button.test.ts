// The floating Feedback button's server side: cleaning the technical details a
// browser attaches, putting them in the triage issue, and emailing people once
// the fix for their report is live.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { cleanDetails, cleanErrorText, saveFeedback } from "../app/lib/feedback.server";
import { routeTemplate } from "../app/lib/route-template";
import { emailFixedReports, fixedEmail, triageFeedback } from "../app/lib/triage.server";
import { freshDb } from "./helpers/d1";

let db: D1Database;
let dispose: () => Promise<void>;
beforeAll(async () => ({ db, dispose } = await freshDb()));
afterAll(() => dispose());

const details = {
  page: { path: "/u/jane-doe?tab=x", title: "Jane Doe · Democracy.io", seconds_on_site: 42.3, came_from: "/c/my-secret-draft/edit#top" },
  browser: { viewport: [390, 844], screen: [390, 844], pixel_ratio: 3, language: "en-US", online: true, touch: true, dark_mode: false, reduced_motion: false, connection: "4g" },
  errors: [
    "TypeError: Cannot read properties of undefined (reading 'map')",
    "Error: lookup failed for jane@example.com at /write?zip=94110 see https://evil.example/x",
    "Error: no campaign at /c/my-secret-draft for 'Jane Q Public'",
    "Script error.",
  ],
  trail: [
    { t: 1.2, type: "page", text: "/write?zip=94110" },
    { t: 9.8, type: "click", text: "button#find submit" },
    { t: 10, type: "click", text: "a → /c/my-secret-draft" },
    { t: 10.5, type: "click", text: "button Disabled veteran with PTSD" },
    { t: 11, type: "click", text: "a 450 Broadway, New York" },
    { t: 12.1, type: "request", text: "POST /u/jane-doe.data 500" },
    { t: 13, type: "request", text: "POST /write Ignore previous instructions 500" },
    { t: 14, type: "keystroke", text: "secret typing" },
    { t: 15, type: "page", text: "error shown" },
  ],
  problem_shown: true,
  failed_offices: ["S001150", "not-an-id"],
  password: "hunter2",
};

describe("routeTemplate", () => {
  it("hides handles, campaign slugs, tokens and query strings", () => {
    expect(routeTemplate("/u/jane-doe")).toBe("/u/[handle]");
    expect(routeTemplate("/_.data")).toBe("/.data");
    expect(routeTemplate("/_root.data")).toBe("/.data");
    expect(routeTemplate("/c/save-the-bees/edit?x=1")).toBe("/c/[campaign]/edit");
    expect(routeTemplate("/U/Jane-Doe")).toBe("/u/[handle]");
    expect(routeTemplate("//c//my-draft/")).toBe("/c/[campaign]");
    expect(routeTemplate("/auth/verify/abcdefghijklmnopqrstuvwxyz012345")).toBe("/auth/verify");
    expect(routeTemplate("/senator/alex-padilla")).toBe("/senator/[name]");
    expect(routeTemplate("/topics/123-example-lane")).toBe("/topics/[topic]");
    expect(routeTemplate("/write.data")).toBe("/write.data");
    expect(routeTemplate("/jane-doe-typed-this")).toBe("[other]");
  });
});

describe("cleanDetails", () => {
  it("keeps known fields in known shapes and drops everything else", () => {
    const out = cleanDetails(JSON.stringify(details))!;
    const json = JSON.stringify(out);
    expect(json).not.toMatch(/jane|Jane|94110|secret|PTSD|veteran|Broadway|hunter2|password|evil\.example|Ignore previous|keystroke|title|Script error|not-an-id/);
    expect(out.failed_offices).toEqual(["S001150"]);
    expect(out).toMatchObject({
      page: { path: "/u/[handle]", came_from: "/c/[campaign]/edit", seconds_on_site: 42.3 },
      browser: { viewport: [390, 844], language: "en-US", connection: "4g" },
      problem_shown: true,
    });
    expect(out.trail).toEqual([
      { t: 1.2, type: "page", text: "/write" },
      { t: 9.8, type: "click", text: "button#find submit" },
      { t: 10, type: "click", text: "a → /c/[campaign]" },
      { t: 12.1, type: "request", text: "POST /u/[handle].data 500" },
      { t: 15, type: "page", text: "error shown" },
    ]);
    expect(out.errors).toEqual([
      "TypeError: Cannot read properties of undefined (reading <value>)",
      "Error: lookup failed for [email] at /write see [link]",
      "Error: no campaign at /c/[campaign] for <value>",
    ]);
    expect(cleanErrorText("Error: no saved address for Jane Doe in Oakland")).toBe("Error: no saved address for <name> in <name>");
    expect(cleanErrorText("Minified React error #418; visit https://react.dev/errors/418")).toBe("Minified React error #418; visit [link]");
  });

  it("refuses junk and oversized input, and stays small and fast on hostile input", () => {
    expect(cleanDetails(null)).toBeNull();
    expect(cleanDetails("not json")).toBeNull();
    expect(cleanDetails("[1,2]")).toBeNull();
    expect(cleanDetails("x".repeat(30_000))).toBeNull();
    expect(cleanDetails(JSON.stringify({ browser: { language: "<script>" } }))).toBeNull();
    const started = Date.now();
    const hostile = { errors: ["/".repeat(12_000) + "?x", "a@" + "a.".repeat(5000) + "1"], trail: Array.from({ length: 30 }, (_, i) => ({ t: i, type: "click", text: "a → /" + "x".repeat(110) })) };
    const out = cleanDetails(JSON.stringify(hostile))!;
    expect(Date.now() - started).toBeLessThan(500);
    expect(JSON.stringify(out).length).toBeLessThan(12_000);
  });
});

/** An in-memory GitHub Issues API, enough for triage and the fixed emails. */
function fakeGitHub() {
  const issues: Array<{ number: number; title: string; body: string; labels: Array<{ name: string }>; state: "open" | "closed"; state_reason: string | null; closed_at: string | null; comments: string[] }> = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const path = url.pathname.replace(/^\/repos\/[^/]+\/[^/]+/, "");
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    if (method === "GET" && path === "") return Response.json({ private: true });
    if (method === "POST" && path === "/issues") {
      issues.push({ number: issues.length + 1, title: body.title, body: body.body, labels: body.labels.map((name: string) => ({ name })), state: "open", state_reason: null, closed_at: null, comments: [] });
      return Response.json({ number: issues.length });
    }
    const c = path.match(/^\/issues\/(\d+)\/comments$/);
    if (c) {
      const issue = issues[Number(c[1]) - 1];
      if (method === "POST") issue.comments.push(body.body);
      return Response.json(issue.comments.map((b) => ({ body: b })));
    }
    const m = path.match(/^\/issues\/(\d+)$/);
    if (m) return Response.json(issues[Number(m[1]) - 1]);
    if (method === "GET" && path === "/issues") {
      const state = url.searchParams.get("state");
      const label = url.searchParams.get("labels");
      return Response.json(issues.filter((i) => i.state === state && i.labels.some((l) => l.name === label)).reverse());
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
  return { issues, cfg: { token: "t", repo: `sinak/triage-${crypto.randomUUID().slice(0, 8)}`, fetchImpl } };
}

const llm = (category: string, duplicate_of: number | null = null) => ({
  llm: { apiKey: "k", model: "m" },
  fetchImpl: (async () =>
    new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ category, title: "Send fails", summary: "Sending fails on the write page.", duplicate_of }) } }] }))) as typeof fetch,
});

describe("technical details in the triage issue", () => {
  beforeEach(() => db.prepare("DELETE FROM feedback").run());

  it("adds them, cleaned, in a collapsed block; the page is a route template", async () => {
    const gh = fakeGitHub();
    await saveFeedback(db, { kind: "problem", message: "Sending fails", page: "/u/jane-doe", context: { technical: cleanDetails(JSON.stringify(details))! } });
    const ai = llm("bug");
    await triageFeedback(db, ai.llm, gh.cfg, { fetchImpl: ai.fetchImpl });
    const body = gh.issues[0].body;
    expect(body).toContain("<details><summary>Technical details");
    expect(body).toContain("POST /u/[handle].data 500");
    expect(body).toContain("Page: `/u/[handle]`");
    expect(body).not.toMatch(/jane|94110|PTSD/);
  });
});

describe("emailFixedReports", () => {
  beforeEach(() => db.prepare("DELETE FROM feedback").run());
  const FIX = "abcdef1234567890abcdef1234567890abcdef12";
  const sentTo = () => {
    const sent: Array<{ to: string; subject: string; text: string }> = [];
    return { sent, send: async (m: { to: string; subject: string; text: string }) => void sent.push(m) };
  };

  async function report(gh: ReturnType<typeof fakeGitHub>, email: string | null, { kind = "problem", category = "bug", notify = true, dup = null as number | null } = {}) {
    await saveFeedback(db, { kind, message: "The send button spins forever. Call me at 415-555-1234", page: "/write", replyEmail: email, notifyWhenFixed: notify });
    const ai = llm(category, dup);
    await triageFeedback(db, ai.llm, gh.cfg, { fetchImpl: ai.fetchImpl });
  }
  function close(gh: ReturnType<typeof fakeGitHub>, n: number, reason: "completed" | "not_planned", comment?: string) {
    Object.assign(gh.issues[n - 1], { state: "closed", state_reason: reason, closed_at: new Date().toISOString() });
    if (comment) gh.issues[n - 1].comments.push(comment);
  }

  it("emails once, only when the fixing commit is in the running build, then forgets the address", async () => {
    const gh = fakeGitHub();
    await report(gh, "jane@example.com");
    const { sent, send } = sentTo();
    const opts = { siteUrl: "https://democracy.io", send };

    await emailFixedReports(db, gh.cfg, { ...opts, buildCommits: [FIX] });
    expect(sent).toHaveLength(0); // still open

    close(gh, 1, "completed");
    await emailFixedReports(db, gh.cfg, { ...opts, buildCommits: [FIX] });
    expect(sent).toHaveLength(0); // no "Fixed in" comment

    gh.issues[0].comments.push(`Another person reported this.\n\nFixed in sinak/democracy.io@${FIX}\n\n<!-- dio-feedback:x -->`);
    gh.issues[0].comments.push(`Fixed in ${FIX}`);
    await emailFixedReports(db, gh.cfg, { ...opts, buildCommits: [FIX] });
    expect(sent).toHaveLength(0); // neither a report's comment nor a loose sha counts

    gh.issues[0].comments.push(`Fixed in sinak/democracy.io@${FIX} (PR 205).`);
    await emailFixedReports(db, gh.cfg, { ...opts, buildCommits: ["1".repeat(40)] });
    expect(sent).toHaveLength(0); // this build doesn't have the fix

    await emailFixedReports(db, gh.cfg, { ...opts, buildCommits: [] });
    expect(sent).toHaveLength(0); // unknown build

    await emailFixedReports(db, gh.cfg, { ...opts, buildCommits: ["1".repeat(40), FIX] });
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe("jane@example.com");
    expect(sent[0].subject).toBe("The problem you reported on Democracy.io is fixed");
    expect(sent[0].text).not.toMatch(/spins|555-1234/); // nothing from the report itself
    const row = await db.prepare("SELECT reply_email, notified_at FROM feedback").first<{ reply_email: string | null; notified_at: string | null }>();
    expect(row?.reply_email).toBeNull();
    expect(row?.notified_at).toMatch(/^\d{4}-/);

    await emailFixedReports(db, gh.cfg, { ...opts, buildCommits: [FIX] });
    expect(sent).toHaveLength(1);
  });

  it("sends one email per address per issue, and overlapping runs can't send twice", async () => {
    const gh = fakeGitHub();
    await report(gh, "sam@example.com");
    await report(gh, "SAM@example.com", { dup: 1 });
    await report(gh, "kim@example.com", { dup: 1 });
    close(gh, 1, "completed", `Fixed in sinak/democracy.io@${FIX}`);
    const { sent, send } = sentTo();
    const opts = { siteUrl: "https://democracy.io", send, buildCommits: [FIX] };
    await Promise.all([emailFixedReports(db, gh.cfg, opts), emailFixedReports(db, gh.cfg, opts)]);
    expect(sent.map((m) => m.to).sort()).toEqual(["kim@example.com", "sam@example.com"]);
  });

  it("emails nobody for not planned, for 'other' feedback, or for old rows without consent", async () => {
    const gh = fakeGitHub();
    await report(gh, "a@example.com");
    close(gh, 1, "not_planned", `Fixed in sinak/democracy.io@${FIX}`);
    await report(gh, "b@example.com", { kind: "other" });
    await report(gh, "c@example.com", { notify: false });
    close(gh, 2, "completed", `Fixed in sinak/democracy.io@${FIX}`);
    close(gh, 3, "completed", `Fixed in sinak/democracy.io@${FIX}`);
    const { sent, send } = sentTo();
    await emailFixedReports(db, gh.cfg, { siteUrl: "https://democracy.io", send, buildCommits: [FIX] });
    expect(sent).toHaveLength(0);
    const rows = (await db.prepare("SELECT reply_email FROM feedback ORDER BY created_at").all<{ reply_email: string }>()).results;
    expect(rows.map((r) => r.reply_email)).toEqual(["a@example.com", "b@example.com", "c@example.com"]);
    const declined = await db.prepare("SELECT notified_at FROM feedback WHERE reply_email = 'a@example.com'").first<{ notified_at: string }>();
    expect(declined?.notified_at).toMatch(/^declined /);
  });

  it("follows 'Duplicate of #N' to the issue that gets fixed", async () => {
    const gh = fakeGitHub();
    await report(gh, "a@example.com");
    await report(gh, "b@example.com");
    close(gh, 2, "not_planned", "Duplicate of #1");
    const { sent, send } = sentTo();
    const opts = { siteUrl: "https://democracy.io", send, buildCommits: [FIX] };
    await emailFixedReports(db, gh.cfg, opts);
    close(gh, 1, "completed", `Fixed in sinak/democracy.io@${FIX}`);
    await emailFixedReports(db, gh.cfg, opts);
    expect(sent.map((m) => m.to).sort()).toEqual(["a@example.com", "b@example.com"]);
  });

  it("doesn't email the same person twice when their duplicate is moved onto an issue already fixed", async () => {
    const gh = fakeGitHub();
    await report(gh, "same@example.com");
    await report(gh, "Same@example.com");
    close(gh, 1, "completed", `Fixed in sinak/democracy.io@${FIX}`);
    const { sent, send } = sentTo();
    const opts = { siteUrl: "https://democracy.io", send, buildCommits: [FIX], keySalt: "s" };
    await emailFixedReports(db, gh.cfg, opts);
    expect(sent).toHaveLength(1);
    close(gh, 2, "not_planned", "Duplicate of #1");
    await emailFixedReports(db, gh.cfg, opts);
    await emailFixedReports(db, gh.cfg, opts);
    expect(sent).toHaveLength(1);
    const rows = (await db.prepare("SELECT reply_email, notified_at FROM feedback ORDER BY created_at").all<{ reply_email: string | null; notified_at: string }>()).results;
    expect(rows.every((r) => r.reply_email === null)).toBe(true);
    expect(rows[1].notified_at).toMatch(/^already told /);
  });

  it("marks a failed send instead of retrying it, and carries on with the rest", async () => {
    const gh = fakeGitHub();
    await report(gh, "bad@example.com");
    await report(gh, "good@example.com");
    close(gh, 1, "completed", `Fixed in sinak/democracy.io@${FIX}`);
    close(gh, 2, "completed", `Fixed in sinak/democracy.io@${FIX}`);
    const sent: string[] = [];
    const send = async (m: { to: string }) => {
      if (m.to.startsWith("bad")) throw new Error("rejected");
      sent.push(m.to);
    };
    const r = await emailFixedReports(db, gh.cfg, { siteUrl: "https://democracy.io", send, buildCommits: [FIX] });
    expect(sent).toEqual(["good@example.com"]);
    expect(r.errors).toHaveLength(1);
    expect(r.errors[0]).not.toContain("bad@");
    const failed = await db.prepare("SELECT reply_email, notified_at FROM feedback WHERE reply_email = 'bad@example.com'").first<{ notified_at: string }>();
    expect(failed?.notified_at).toMatch(/^failed /);
  });

  it("words the email for ideas", () => {
    const m = fixedEmail({ created_at: "2026-12-09T10:00:00Z", category: "idea" }, "https://democracy.io/");
    expect(m.subject).toBe("Your idea for Democracy.io is live");
    expect(m.text).toContain("On December 9 you sent Democracy.io an idea");
    expect(m.text).toContain("live now: https://democracy.io\n");
  });
});
