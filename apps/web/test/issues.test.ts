import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  MIN_PUBLIC_COUNT,
  approveIssue,
  cleanIssueName,
  isAdmin,
  mergeIssue,
  rejectIssue,
  tagSpecificIssues,
  topicDirectory,
  topicStats,
} from "../app/lib/issues.server";
import { trendingTopics } from "../app/lib/trending.server";
import { freshDb, insertSubmission } from "./helpers/d1";

let db: D1Database;
let dispose: () => Promise<void>;
beforeAll(async () => ({ db, dispose } = await freshDb()));
afterAll(() => dispose());

const now = new Date().toISOString();

function fakeNamer(name: string | null, seen: unknown[] = []) {
  return (async (_u: RequestInfo | URL, init?: RequestInit) => {
    seen.push(JSON.parse(JSON.parse(String(init?.body)).messages[1].content));
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ name }) } }] }));
  }) as typeof fetch;
}

async function people(n: number, fields: Record<string, string | number | null>) {
  for (let i = 0; i < n; i++) {
    const batch = crypto.randomUUID();
    // Each person writes to two offices; they still count once.
    await insertSubmission(db, { batch_id: batch, submitted_at: now, ...fields });
    await insertSubmission(db, { batch_id: batch, submitted_at: now, bioguide_id: "P000197", ...fields });
  }
}

describe("cleanIssueName", () => {
  it("trims quotes and rejects junk", () => {
    expect(cleanIssueName('"school counselor funding."')).toBe("School counselor funding");
    expect(cleanIssueName("ab")).toBeNull();
    expect(cleanIssueName(42)).toBeNull();
  });
});

describe("background tagging and admin review", () => {
  it("suggests an issue, counts it toward the area until approved, then on its own", async () => {
    await people(MIN_PUBLIC_COUNT, { issue_id: "pa-education", state_abbreviation: "CA", message_body: "Fund school counselors please, our kids need them." });
    const seen: unknown[] = [];
    const r = await tagSpecificIssues(db, { apiKey: "k" }, { fetchImpl: fakeNamer("School counselor funding", seen) });
    expect(r).toEqual({ tagged: MIN_PUBLIC_COUNT, checked: MIN_PUBLIC_COUNT });
    expect((seen[0] as { policyArea: string }).policyArea).toBe("Education");

    const issue = await db.prepare("SELECT * FROM issues WHERE name = 'School counselor funding'").first<{ id: string; status: string; slug: string }>();
    expect(issue?.status).toBe("suggested");

    // A second run reuses the existing issue rather than creating another.
    await people(1, { issue_id: "pa-education" });
    await tagSpecificIssues(db, { apiKey: "k" }, { fetchImpl: fakeNamer("school counselor funding") });
    expect((await db.prepare("SELECT count(*) AS n FROM issues WHERE lower(name) = 'school counselor funding'").first())?.n).toBe(1);

    let dir = await topicDirectory(db);
    const edu = dir.find((a) => a.slug === "education")!;
    expect(edu.people).toBe(MIN_PUBLIC_COUNT + 1);
    expect(edu.issues).toEqual([]);
    expect(await trendingTopics(db, { min: 1 })).toEqual([{ slug: "education", name: "Education", count: MIN_PUBLIC_COUNT + 1 }]);

    await approveIssue(db, issue!.id);
    dir = await topicDirectory(db);
    expect(dir.find((a) => a.slug === "education")!.issues).toEqual([{ slug: issue!.slug, name: "School counselor funding", people: MIN_PUBLIC_COUNT + 1 }]);
    const stats = await topicStats(db, { id: issue!.id, kind: "issue" });
    expect(stats.month).toBe(MIN_PUBLIC_COUNT + 1);
    expect(stats.topStates).toEqual([{ state: "CA", people: MIN_PUBLIC_COUNT }]);
    // The area page still includes its issues' messages.
    expect((await topicStats(db, { id: "pa-education", kind: "policy_area" })).month).toBe(MIN_PUBLIC_COUNT + 1);
  });

  it("leaves a message unchecked when the AI is down, and checked with no issue when it says null", async () => {
    await people(1, { issue_id: "pa-health" });
    const down = (async () => new Response("", { status: 503 })) as unknown as typeof fetch;
    expect(await tagSpecificIssues(db, { apiKey: "k" }, { fetchImpl: down })).toEqual({ tagged: 0, checked: 1 });
    expect((await db.prepare("SELECT count(*) AS n FROM message_submissions WHERE issue_id = 'pa-health' AND issue_checked = 0").first())?.n).toBe(2);
    await tagSpecificIssues(db, { apiKey: "k" }, { fetchImpl: fakeNamer(null) });
    expect((await db.prepare("SELECT count(*) AS n FROM message_submissions WHERE issue_id = 'pa-health' AND issue_checked = 1").first())?.n).toBe(2);
  });

  it("merges duplicates into an approved issue and folds rejected ones back", async () => {
    await people(1, { issue_id: "pa-education" });
    await tagSpecificIssues(db, { apiKey: "k" }, { fetchImpl: fakeNamer("Funding for school counselors") });
    const dup = await db.prepare("SELECT id FROM issues WHERE name = 'Funding for school counselors'").first<{ id: string }>();
    const target = await db.prepare("SELECT id FROM issues WHERE name = 'School counselor funding'").first<{ id: string }>();
    await mergeIssue(db, dup!.id, target!.id);
    expect((await topicStats(db, { id: target!.id, kind: "issue" })).month).toBe(MIN_PUBLIC_COUNT + 2);

    await people(1, { issue_id: "pa-education" });
    await tagSpecificIssues(db, { apiKey: "k" }, { fetchImpl: fakeNamer("Something odd") });
    const odd = await db.prepare("SELECT id FROM issues WHERE name = 'Something odd'").first<{ id: string }>();
    await rejectIssue(db, odd!.id);
    expect((await db.prepare("SELECT count(*) AS n FROM message_submissions WHERE issue_id = ?").bind(odd!.id).first())?.n).toBe(0);
    await expect(mergeIssue(db, odd!.id, odd!.id)).rejects.toThrow();
  });
});

describe("isAdmin", () => {
  it("matches any listed email, case-insensitively", () => {
    expect(isAdmin({ email: "Sina@Example.com" }, "a@b.c, sina@example.com")).toBe(true);
    expect(isAdmin({ email: "x@example.com" }, "sina@example.com")).toBe(false);
    expect(isAdmin({ email: "x@example.com" }, undefined)).toBe(false);
    expect(isAdmin(null, "x@example.com")).toBe(false);
  });
});
