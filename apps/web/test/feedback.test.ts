import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  browserLabel,
  errorFingerprint,
  isClientNoise,
  recordError,
  safePage,
  saveFeedback,
  scrub,
  validateFeedback,
} from "../app/lib/feedback.server";
import { checkFormHealth, feedbackDigest, fileErrors, triageFeedback } from "../app/lib/triage.server";
import { freshDb, insertSubmission } from "./helpers/d1";
import { NO_FORM_OFFICES, OWN_SENDER_OFFICES } from "@dio/core";

let db: D1Database;
let dispose: () => Promise<void>;
beforeAll(async () => ({ db, dispose } = await freshDb()));
afterAll(() => dispose());

/** An in-memory GitHub Issues API that records every call. */
function fakeGitHub() {
  const issues: Array<{ number: number; title: string; body: string; labels: Array<{ name: string }>; state: "open" | "closed"; state_reason?: string | null; closed_at: string | null; comments: string[] }> = [];
  const calls: string[] = [];
  const state = { private: true };
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const path = url.pathname.replace(/^\/repos\/[^/]+\/[^/]+/, "");
    calls.push(`${method} ${path}`);
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    if (method === "GET" && path === "") return Response.json({ private: state.private });
    if (method === "POST" && path === "/issues") {
      const issue = { number: issues.length + 1, title: body.title, body: body.body, labels: body.labels.map((name: string) => ({ name })), state: "open" as const, closed_at: null, comments: [] };
      issues.push(issue);
      return Response.json({ number: issue.number });
    }
    const m = path.match(/^\/issues\/(\d+)(\/comments)?$/);
    if (m) {
      const issue = issues[Number(m[1]) - 1];
      if (m[2]) {
        issue.comments.push(body.body);
        return Response.json({});
      }
      if (method === "PATCH") {
        issue.state = body.state;
        issue.closed_at = body.state === "closed" ? new Date().toISOString() : null;
      }
      return Response.json(issue);
    }
    if (method === "GET" && path === "/issues") {
      const label = url.searchParams.get("labels");
      return Response.json(issues.filter((i) => i.state === "open" && i.labels.some((l) => l.name === label)).reverse());
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
  // A distinct repo name per fake, so the privacy cache doesn't leak between tests.
  return { issues, calls, state, cfg: { token: "t", repo: `sinak/triage-${crypto.randomUUID().slice(0, 8)}`, fetchImpl } };
}

function fakeLlm(answer: (input: { feedback: { message: string } }) => unknown) {
  const seen: unknown[] = [];
  const fetchImpl = (async (_u: RequestInfo | URL, init?: RequestInit) => {
    const input = JSON.parse(JSON.parse(String(init?.body)).messages[1].content);
    seen.push(input);
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(answer(input)) } }] }));
  }) as typeof fetch;
  return { seen, fetchImpl, llm: { apiKey: "k", model: "m" } };
}

describe("scrub", () => {
  it("removes emails, phones, addresses, ZIPs and query strings", () => {
    const out = scrub("Jane jane.doe+x@example.com (415) 555-1234 lives at 123 Main Street, 94110. See https://democracy.io/write?addr=123&zip=94110#x");
    expect(out).not.toMatch(/jane\.doe|555-1234|123 Main|94110|addr=/);
    expect(out).toContain("[email]");
    expect(out).toContain("[phone]");
    expect(out).toContain("[address]");
    expect(out).toContain("https://democracy.io/write?…");
  });
  it("catches numbered, all-caps and quadrant streets, PO boxes and tokens in relative links", () => {
    const out = scrub("Ship to 450 5TH AVE NW Apt 3, or PO Box 123. Retry /auth/verify?token=abc123def");
    expect(out).not.toMatch(/450|5TH|Box 123|abc123def/);
  });
  it("leaves ordinary error text alone", () => {
    expect(scrub("TypeError: Cannot read properties of undefined (reading 'map')")).toBe("TypeError: Cannot read properties of undefined (reading 'map')");
  });
});

describe("small helpers", () => {
  it("labels browsers without the full user agent", () => {
    expect(browserLabel("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1")).toBe("Safari on iOS");
    expect(browserLabel("Mozilla/5.0 (Windows NT 10.0) Chrome/140.0 Safari/537.36 Edg/140.0")).toBe("Edge on Windows");
    expect(browserLabel(null)).toBeNull();
  });
  it("accepts only same-site paths", () => {
    expect(safePage("/write?zip=94110")).toBe("/write");
    expect(safePage("//evil.com/x")).toBeNull();
    expect(safePage("https://evil.com")).toBeNull();
    expect(safePage("/\\evil.com")).toBeNull();
  });
  it("validates feedback", () => {
    expect(validateFeedback({ kind: "problem", message: "The send button does nothing" })).toEqual([]);
    expect(validateFeedback({ kind: "nope", message: "hi" })).toHaveLength(2);
    expect(validateFeedback({ kind: "idea", message: "Add dark mode please", replyEmail: "not-an-email" })).toHaveLength(1);
  });
  it("drops browser-extension and network noise", () => {
    expect(isClientNoise("Script error.")).toBe(true);
    expect(isClientNoise("x is undefined", "at foo (chrome-extension://abc/content.js:1:2)")).toBe(true);
    expect(isClientNoise("TypeError: Failed to fetch")).toBe(true);
    expect(isClientNoise("TypeError: x.map is not a function")).toBe(false);
  });
  it("ignores Safari's missing Dark Reader global even when the stack points at the page", () => {
    const stack = "global code@https://democracy.io/:1:1";
    expect(isClientNoise("Can't find variable: DarkReader", stack)).toBe(true);
    expect(isClientNoise("Can't find variable: DarkReaderSettings", stack)).toBe(false);
  });
  it("drops errors from scripts that in-app browsers inject", () => {
    expect(isClientNoise("Can't find variable: __gCrWeb", "global code@https://democracy.io/:1:9")).toBe(true);
    expect(isClientNoise("undefined is not an object (evaluating 'window.ethereum.selectedAddress = undefined')")).toBe(true);
    expect(isClientNoise("Can't find variable: _AutofillCallbackHandler")).toBe(true);
    expect(isClientNoise("Can't find variable: dioState")).toBe(false);
  });
});

describe("error grouping", () => {
  beforeEach(() => db.prepare("DELETE FROM error_groups").run());

  it("groups the same error with different ids and numbers", async () => {
    const a = await errorFingerprint({ source: "client", name: "TypeError", message: "Cannot find campaign 3f2a9c1e-1111-4222-8333-444455556666 at index 4", stack: "at load (https://x/assets/campaign-AbC12345.js:10:5)" });
    const b = await errorFingerprint({ source: "client", name: "TypeError", message: "Cannot find campaign 9e8d7c6b-1111-4222-8333-444455556666 at index 17", stack: "at load (https://x/assets/campaign-ZzZ98765.js:11:9)" });
    expect(a).toBe(b);
    const c = await errorFingerprint({ source: "server", name: "TypeError", message: "Cannot find campaign x at index 4" });
    expect(c).not.toBe(a);
  });

  it("keeps chunk failures separate by file and status and counts repeated 404s", async () => {
    const missing = "Failed to load /assets/report-error-BLPHvqLV.js (HTTP 404)";
    const other = "Failed to load /assets/home-CA-hqIaW.js (HTTP 404)";
    const unavailable = "Failed to load /assets/report-error-BLPHvqLV.js (HTTP 503)";
    for (const message of [missing, other, missing, unavailable]) {
      expect(isClientNoise(message)).toBe(false);
      await recordError(db, { source: "client", name: "ChunkLoadError", message });
    }
    const rows = await db.prepare("SELECT message, count FROM error_groups ORDER BY message").all();
    expect(rows.results).toEqual([
      { message: other, count: 1 },
      { message: missing, count: 2 },
      { message: unavailable, count: 1 },
    ]);
  });

  it("counts repeats and stores scrubbed text", async () => {
    await recordError(db, { source: "server", name: "Error", message: "Lookup failed for jane@example.com", route: "/write?zip=94110" });
    await recordError(db, { source: "server", name: "Error", message: "Lookup failed for bob@example.org", route: "/write" });
    const rows = (await db.prepare("SELECT message, route, count FROM error_groups").all<{ message: string; route: string; count: number }>()).results;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ message: "Lookup failed for [email]", route: "/write", count: 2 });
  });
});

describe("triageFeedback", () => {
  beforeEach(() => db.prepare("DELETE FROM feedback").run());

  it("files bugs and ideas with an AI summary, never the raw text or email", async () => {
    const gh = fakeGitHub();
    await saveFeedback(db, { kind: "problem", message: "I'm Jane Roe at 12 Oak Street. The send button spins forever", page: "/write?x=1", replyEmail: "jane@example.com", userAgent: "Mozilla/5.0 (Macintosh; Mac OS X) Safari/605.1.15", context: { failedOffices: ["S001150"] } });
    await saveFeedback(db, { kind: "idea", message: "please add dark mode, call me at 415-555-1234" });
    await saveFeedback(db, { kind: "other", message: "BUY CHEAP WATCHES" });
    const ai = fakeLlm((i) =>
      i.feedback.message.includes("send button")
        ? { category: "bug", title: "Send button spins forever", summary: "The send button spins forever on the write page.", duplicate_of: null }
        : i.feedback.message.includes("dark mode")
          ? { category: "idea", title: "Dark mode", summary: "Wants a dark mode. Call 415-555-1234.", duplicate_of: null }
          : { category: "spam", title: "", summary: "", duplicate_of: null },
    );
    const r = await triageFeedback(db, ai.llm, gh.cfg, { fetchImpl: ai.fetchImpl });
    expect(r.triaged).toBe(3);
    expect(gh.issues.map((i) => i.title)).toEqual(["Send button spins forever", "Dark mode"]);
    const all = JSON.stringify(gh.issues);
    expect(all).not.toMatch(/Jane|Oak Street|jane@example|555-1234/);
    // The model never saw the address, email or phone number either.
    expect(JSON.stringify(ai.seen)).not.toMatch(/12 Oak Street|555-1234/);
    expect(gh.issues[0].body).toContain("`/write`");
    expect(gh.issues[0].body).toContain("Offices that rejected the message: S001150");
    expect(gh.issues[0].labels.map((l) => l.name)).toEqual(["from-site", "bug"]);
    const statuses = (await db.prepare("SELECT category, status, github_issue FROM feedback ORDER BY created_at").all()).results;
    expect(statuses.map((s) => s.status).sort()).toEqual(["filed", "filed", "not_filed"]);
  });

  it("keeps answers that don't fit the schema for a person, and doesn't let them stall the queue", async () => {
    const gh = fakeGitHub();
    await saveFeedback(db, { kind: "problem", message: "first one, model goes off script" });
    await saveFeedback(db, { kind: "problem", message: "second one is fine" });
    const ai = fakeLlm((i) => (i.feedback.message.startsWith("first") ? { category: "urgent!!", title: "x" } : { category: "bug", title: "Second", summary: "A bug." }));
    await triageFeedback(db, ai.llm, gh.cfg, { fetchImpl: ai.fetchImpl });
    const rows = (await db.prepare("SELECT message, status, category FROM feedback ORDER BY created_at").all<{ message: string; status: string; category: string }>()).results;
    expect(rows.map((r) => [r.status, r.category])).toEqual([["not_filed", "unclassified"], ["filed", "bug"]]);
    expect(gh.issues).toHaveLength(1);
  });

  it("strips links and markup the model puts in titles and summaries", async () => {
    const gh = fakeGitHub();
    await saveFeedback(db, { kind: "idea", message: "add a link" });
    const ai = fakeLlm(() => ({ category: "idea", title: "Add [this](https://evil.example) @someone", summary: "See https://evil.example/x and <img src=x>.", duplicate_of: null }));
    await triageFeedback(db, ai.llm, gh.cfg, { fetchImpl: ai.fetchImpl });
    expect(gh.issues[0].title).not.toMatch(/https?:|\[|\]|\(/);
    expect(gh.issues[0].title).not.toContain("@someone");
    expect(gh.issues[0].body).not.toMatch(/evil\.example|<img/);
  });

  it("files nothing while GitHub isn't set up or the repo is public, and files the backlog later", async () => {
    await saveFeedback(db, { kind: "problem", message: "Broken thing" });
    const ai = fakeLlm(() => ({ category: "bug", title: "Broken thing", summary: "It is broken.", duplicate_of: null }));
    await triageFeedback(db, ai.llm, {}, { fetchImpl: ai.fetchImpl });
    const pub = fakeGitHub();
    pub.state.private = false;
    await triageFeedback(db, ai.llm, pub.cfg, { fetchImpl: ai.fetchImpl });
    expect(pub.issues).toHaveLength(0);
    expect(ai.seen).toHaveLength(0);
    expect((await db.prepare("SELECT status FROM feedback").first<{ status: string }>())?.status).toBe("new");
    const gh = fakeGitHub();
    await triageFeedback(db, ai.llm, gh.cfg, { fetchImpl: ai.fetchImpl });
    expect(gh.issues).toHaveLength(1);
  });

  it("comments on an existing issue for duplicates", async () => {
    const gh = fakeGitHub();
    await saveFeedback(db, { kind: "problem", message: "Map page is blank" });
    const ai = fakeLlm(() => ({ category: "bug", title: "Map page blank", summary: "The map page is blank.", duplicate_of: null }));
    await triageFeedback(db, ai.llm, gh.cfg, { fetchImpl: ai.fetchImpl });
    await saveFeedback(db, { kind: "problem", message: "The map is empty for me too" });
    const ai2 = fakeLlm(() => ({ category: "bug", title: "Map empty", summary: "The map page shows nothing.", duplicate_of: 1 }));
    await triageFeedback(db, ai2.llm, gh.cfg, { fetchImpl: ai2.fetchImpl });
    expect(gh.issues).toHaveLength(1);
    expect(gh.issues[0].comments[0]).toContain("Another person reported this");
    // The AI saw existing issues so it could spot the duplicate.
    expect((ai2.seen[0] as { existing_issues: unknown[] }).existing_issues).toEqual([{ number: 1, title: "Map page blank" }]);
  });

  it("leaves feedback waiting when AI is unavailable", async () => {
    await saveFeedback(db, { kind: "problem", message: "Something broke" });
    const down = (async () => new Response("down", { status: 503 })) as typeof fetch;
    await triageFeedback(db, { apiKey: "k" }, fakeGitHub().cfg, { fetchImpl: down });
    expect((await db.prepare("SELECT status FROM feedback").first<{ status: string }>())?.status).toBe("new");
  });
});

describe("fileErrors", () => {
  beforeEach(() => db.prepare("DELETE FROM error_groups").run());
  const crash = () => recordError(db, { source: "client", name: "TypeError", message: "x.map is not a function", stack: "at render (app.js:1:1)" });

  it("files browser errors only once they repeat, then updates on growth and reopens when one comes back", async () => {
    const gh = fakeGitHub();
    await crash();
    expect(await fileErrors(db, gh.cfg)).toEqual({ filed: 0, updated: 0 });
    await crash();
    await crash();
    expect(await fileErrors(db, gh.cfg)).toEqual({ filed: 1, updated: 0 });
    expect(gh.issues[0].labels.map((l) => l.name)).toEqual(["error", "bug"]);
    expect(gh.issues[0].body).toContain("treat it as a lead to verify");
    // A couple more occurrences aren't worth a comment.
    await crash();
    await crash();
    expect(await fileErrors(db, gh.cfg)).toEqual({ filed: 0, updated: 0 });
    expect(gh.issues[0].comments).toHaveLength(0);
    for (let i = 0; i < 5; i++) await crash();
    expect(await fileErrors(db, gh.cfg)).toEqual({ filed: 0, updated: 1 });
    expect(gh.issues[0].comments[0]).toContain("Still happening: 10 times");

    // Fixed and closed; a single new occurrence reopens it.
    gh.issues[0].state = "closed";
    gh.issues[0].closed_at = new Date(Date.now() - 1000).toISOString();
    await crash();
    expect(await fileErrors(db, gh.cfg)).toEqual({ filed: 0, updated: 1 });
    expect(gh.issues[0].state).toBe("open");
    expect(gh.issues[0].comments[1]).toContain("Reopening");
  });

  it("leaves an error closed as not planned closed, and only comments when it keeps growing", async () => {
    const gh = fakeGitHub();
    for (let i = 0; i < 3; i++) await crash();
    expect((await fileErrors(db, gh.cfg)).filed).toBe(1);
    Object.assign(gh.issues[0], { state: "closed", state_reason: "not_planned", closed_at: new Date(Date.now() - 1000).toISOString() });
    await crash();
    expect(await fileErrors(db, gh.cfg)).toEqual({ filed: 0, updated: 0 });
    expect(gh.issues[0].state).toBe("closed");
    expect(gh.issues[0].comments).toHaveLength(0);
    for (let i = 0; i < 5; i++) await crash();
    expect(await fileErrors(db, gh.cfg)).toEqual({ filed: 0, updated: 1 });
    expect(gh.issues[0].state).toBe("closed");
    expect(gh.issues[0].comments[0]).toMatch(/Still happening: 9 times.*stays closed/);
  });

  it("files server errors right away, a few at a time", async () => {
    const gh = fakeGitHub();
    for (let i = 0; i < 8; i++) await recordError(db, { source: "server", name: "Error", message: `boom ${"abcdefgh"[i]}`, stack: `at f${"abcdefgh"[i]} (x.js:1:1)` });
    expect((await fileErrors(db, gh.cfg)).filed).toBe(5);
    expect((await fileErrors(db, gh.cfg)).filed).toBe(3);
  });

  it("does nothing without GitHub configured", async () => {
    await recordError(db, { source: "server", message: "boom" });
    expect(await fileErrors(db, {})).toEqual({ filed: 0, updated: 0 });
  });
});

describe("checkFormHealth", () => {
  const recent = () => new Date(Date.now() - 3600_000).toISOString();
  beforeEach(async () => {
    await db.prepare("DELETE FROM message_submissions").run();
    await db.prepare("DELETE FROM form_health").run();
  });

  it("points to our sender's YAML and deploy for an office we handle", async () => {
    const gh = fakeGitHub();
    for (let i = 0; i < 3; i++) await insertSubmission(db, { bioguide_id: "M001153", delivery_status: "error", delivery_error: "bot_wall", submitted_at: recent() });
    OWN_SENDER_OFFICES.push("M001153");
    try {
      await checkFormHealth(db, gh.cfg);
    } finally {
      OWN_SENDER_OFFICES.pop();
    }
    const body = gh.issues[0].body;
    expect(body).toContain("Errors from our sender");
    expect(body).toContain("apps/sender/members/M001153.yaml");
    expect(body).toContain("docs/own-sender.md");
    expect(body).toMatch(/deploy the sender/i);
    expect(body).not.toMatch(/Phantom|contact-congress/);
  });

  it("flags an office whose form keeps failing, ignoring relay and CAPTCHA failures", async () => {
    const gh = fakeGitHub();
    for (let i = 0; i < 4; i++) await insertSubmission(db, { bioguide_id: "S001150", delivery_status: "error", delivery_error: "Capybara::ElementNotFound: Unable to find css \"#input_2_39\"", submitted_at: recent() });
    await insertSubmission(db, { bioguide_id: "S001150", delivery_status: "success", submitted_at: recent() });
    // Another office failing only because the relay was down: not a form problem.
    for (let i = 0; i < 5; i++) await insertSubmission(db, { bioguide_id: "P000197", delivery_status: "error", delivery_error: "Relay unreachable: TimeoutError", submitted_at: recent() });
    for (let i = 0; i < 3; i++) await insertSubmission(db, { bioguide_id: "B001288", delivery_status: "error", delivery_error: "captcha_after_retry", submitted_at: recent() });
    const r = await checkFormHealth(db, gh.cfg, { nameFor: (id) => (id === "S001150" ? "Sen. Adam Schiff" : id) });
    expect(r).toEqual({ flagged: ["S001150"], recovered: [], outage: false });
    expect(gh.issues).toHaveLength(1);
    expect(gh.issues[0].title).toBe("Broken form: Sen. Adam Schiff (S001150)");
    expect(gh.issues[0].body).toContain("4 of 5 messages failed");
    expect(gh.issues[0].body).toContain("Errors from Phantom");
    expect(gh.issues[0].body).toContain("unitedstates/contact-congress");
    expect(gh.issues[0].body).toContain("<!-- dio-form:S001150 -->");

    // Next hour, still failing: no new issue or comment.
    await checkFormHealth(db, gh.cfg);
    expect(gh.issues).toHaveLength(1);
    expect(gh.issues[0].comments).toHaveLength(0);
  });

  it("adds to an issue the daily form check already opened", async () => {
    const gh = fakeGitHub();
    gh.issues.push({ number: 1, title: "Broken form: S001150", body: "Form check failed\n<!-- dio-form:S001150 -->", labels: [{ name: "broken-form" }], state: "open", closed_at: null, comments: [] });
    for (let i = 0; i < 3; i++) await insertSubmission(db, { bioguide_id: "S001150", delivery_status: "error", delivery_error: "Element not found", submitted_at: recent() });
    await checkFormHealth(db, gh.cfg);
    expect(gh.issues).toHaveLength(1);
    expect(gh.issues[0].comments[0]).toContain("Real deliveries are failing too");
  });

  it("files one outage issue when nearly every office fails", async () => {
    const gh = fakeGitHub();
    for (const id of ["A000001", "A000002", "A000003", "A000004", "A000005", "A000006"]) {
      for (let i = 0; i < 3; i++) await insertSubmission(db, { bioguide_id: id, delivery_status: "error", delivery_error: "InvalidAccessKeyId", submitted_at: recent() });
    }
    const r = await checkFormHealth(db, gh.cfg);
    expect(r.outage).toBe(true);
    expect(gh.issues.map((i) => i.title)).toEqual(["Delivery outage: messages are failing for nearly every office"]);
    // Next hour: same outage, no duplicate issue.
    await db.prepare("DELETE FROM form_health").run();
    await checkFormHealth(db, gh.cfg);
    expect(gh.issues).toHaveLength(1);
    expect(gh.issues[0].comments[0]).toContain("Real deliveries are failing too");
  });

  it("doesn't call an office recovered during an outage, or without a success", async () => {
    const gh = fakeGitHub();
    for (let i = 0; i < 3; i++) await insertSubmission(db, { bioguide_id: "S001150", delivery_status: "error", delivery_error: "Element not found", submitted_at: recent() });
    await checkFormHealth(db, gh.cfg);
    // Its failures age out, but nothing has succeeded since.
    await db.prepare("UPDATE message_submissions SET submitted_at = ?").bind(new Date(Date.now() - 8 * 86400_000).toISOString()).run();
    expect((await checkFormHealth(db, gh.cfg)).recovered).toEqual([]);
    // Now an outage hits every office (S001150 included): still not "recovered".
    for (const id of ["A000001", "A000002", "A000003", "A000004", "A000005"]) {
      for (let i = 0; i < 3; i++) await insertSubmission(db, { bioguide_id: id, delivery_status: "error", delivery_error: "InvalidAccessKeyId", submitted_at: recent() });
    }
    await insertSubmission(db, { bioguide_id: "S001150", delivery_status: "success", submitted_at: recent() });
    expect((await checkFormHealth(db, gh.cfg)).recovered).toEqual([]);
  });

  it("explains a handoff-only flag change once without claiming delivery or closing the issue", async () => {
    const gh = fakeGitHub();
    const now = Date.now();
    for (let i = 0; i < 3; i++) {
      await insertSubmission(db, { bioguide_id: "B001243", delivery_status: "error", delivery_error: "Element not found", submitted_at: recent() });
    }
    await checkFormHealth(db, gh.cfg, { now });
    const later = now + 8 * 86400_000;
    await insertSubmission(db, {
      bioguide_id: "B001243", delivery_status: "queued_an", submitted_at: new Date(later - 3600_000).toISOString(),
      delivery_error: "an_assumed: An error has occurred while filling out the remote form.",
    });
    await checkFormHealth(db, gh.cfg, { now: later });
    await checkFormHealth(db, gh.cfg, { now: later + 3600_000 });
    expect(gh.issues[0].state).toBe("open");
    expect(gh.issues[0].comments).toHaveLength(1);
    expect(gh.issues[0].comments[0]).toMatch(/queued_an.*Action Network/);
    expect(gh.issues[0].comments[0]).not.toMatch(/fixed|delivered|\n|an_assumed/i);
  });

  it("notes recovery once messages get through again", async () => {
    const gh = fakeGitHub();
    const old = new Date(Date.now() - 8 * 86400_000).toISOString();
    for (let i = 0; i < 3; i++) await insertSubmission(db, { bioguide_id: "S001150", delivery_status: "error", delivery_error: "Element not found", submitted_at: recent() });
    await checkFormHealth(db, gh.cfg);
    // The failures age out of the window and new messages succeed.
    await db.prepare("UPDATE message_submissions SET submitted_at = ?").bind(old).run();
    await new Promise((r) => setTimeout(r, 5));
    await insertSubmission(db, { bioguide_id: "S001150", delivery_status: "success", submitted_at: new Date().toISOString() });
    const r = await checkFormHealth(db, gh.cfg);
    expect(r.recovered).toEqual(["S001150"]);
    expect(gh.issues[0].comments.at(-1)).toContain("delivered again");
  });
});

describe("checkFormHealth and the no-contact-form list", () => {
  const ago = (hours: number) => new Date(Date.now() - hours * 3600_000).toISOString();
  const formError = { delivery_status: "error", delivery_error: "An error has occurred while filling out the remote form." };
  beforeEach(async () => {
    await db.prepare("DELETE FROM message_submissions").run();
    await db.prepare("DELETE FROM form_health").run();
  });

  it("notes every listed office as fine, each run", async () => {
    const listed = NO_FORM_OFFICES[0].bioguide;
    await db.prepare("INSERT INTO form_health (bioguide_id, status, failures, attempts, github_issue, updated_at) VALUES (?, 'failing', 5, 5, 47, ?)").bind(listed, ago(48)).run();
    for (let i = 0; i < 5; i++) await insertSubmission(db, { bioguide_id: listed, ...formError, submitted_at: ago(50) });
    const gh = fakeGitHub();
    const now = Date.now();
    expect(await checkFormHealth(db, gh.cfg, { now })).toEqual({ flagged: [], recovered: [], outage: false });
    const rows = (await db.prepare("SELECT bioguide_id, status, github_issue, updated_at FROM form_health ORDER BY bioguide_id").all<{ bioguide_id: string; status: string; github_issue: number | null; updated_at: string }>()).results;
    expect(rows.map((r) => r.bioguide_id)).toEqual(NO_FORM_OFFICES.map((o) => o.bioguide).sort());
    expect(rows.every((r) => r.status === "ok" && r.updated_at === new Date(now).toISOString())).toBe(true);
    // The issue it was flagged under is kept, for the fixer to close.
    expect(rows.find((r) => r.bioguide_id === listed)?.github_issue).toBe(47);
    expect(gh.issues).toHaveLength(0);
  });

  it("doesn't flag an office for what failed before it came off the list (triage #90)", async () => {
    // Booker: five failures, then two days on the list, then removed. Last noted as listed an hour ago.
    for (const hours of [110, 109, 100, 80, 79]) await insertSubmission(db, { bioguide_id: "B001288", ...formError, submitted_at: ago(hours) });
    await db.prepare("INSERT INTO form_health (bioguide_id, status, failures, attempts, updated_at) VALUES ('B001288', 'ok', 0, 0, ?)").bind(ago(1)).run();
    const gh = fakeGitHub();
    expect((await checkFormHealth(db, gh.cfg)).flagged).toEqual([]);
    expect(gh.issues).toHaveLength(0);
    // A success after that changes nothing.
    await insertSubmission(db, { bioguide_id: "B001288", delivery_status: "success", submitted_at: ago(0.5) });
    expect((await checkFormHealth(db, gh.cfg)).flagged).toEqual([]);
    // New failures after it came off the list still count.
    for (let i = 0; i < 3; i++) await insertSubmission(db, { bioguide_id: "B001288", ...formError, submitted_at: ago(0.25) });
    expect((await checkFormHealth(db, gh.cfg)).flagged).toEqual(["B001288"]);
    expect(gh.issues[0].body).toContain("3 of 4 messages failed");
  });

  it("counts only what happened since an office recovered", async () => {
    const gh = fakeGitHub();
    for (let i = 0; i < 3; i++) await insertSubmission(db, { bioguide_id: "S001150", ...formError, submitted_at: ago(30) });
    const flaggedAt = Date.now() - 29 * 3600_000;
    expect((await checkFormHealth(db, gh.cfg, { now: flaggedAt })).flagged).toEqual(["S001150"]);
    // The fix lands and four messages get through: under half now fail, so it has recovered.
    for (let i = 0; i < 4; i++) await insertSubmission(db, { bioguide_id: "S001150", delivery_status: "success", submitted_at: ago(20) });
    const recoveredAt = Date.now() - 19 * 3600_000;
    expect((await checkFormHealth(db, gh.cfg, { now: recoveredAt })).recovered).toEqual(["S001150"]);
    // One stray failure later: with the three old ones it would be 4 of 8, but those were before the fix.
    await insertSubmission(db, { bioguide_id: "S001150", ...formError, submitted_at: ago(2) });
    expect((await checkFormHealth(db, gh.cfg)).flagged).toEqual([]);
  });
});

describe("feedbackDigest", () => {
  it("summarizes the week", async () => {
    await db.prepare("DELETE FROM feedback").run();
    await saveFeedback(db, { kind: "idea", message: "dark mode" });
    await db.prepare("UPDATE feedback SET category = 'idea', summary = 'Wants a dark mode.', github_issue = 7").run();
    const lines = await feedbackDigest(db, new Date(Date.now() - 7 * 86400_000).toISOString());
    expect(lines.join("\n")).toContain("- idea: 1");
    expect(lines.join("\n")).toContain("Wants a dark mode. (#7)");
  });
});
