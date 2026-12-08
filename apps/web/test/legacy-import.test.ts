import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { freshDb } from "./helpers/d1";
import { insertStatements, isoTime, parseCsv, policyAreaFor } from "../scripts/legacy-import-lib";

const header =
  "id,batch_id,submitted_at,endpoint,request_ip_hash,bioguide_id,recipient_name,topic,subject,message_body,subject_length,message_length,state_abbreviation,district,county,campaign_tag,campaign_uuid,campaign_org_name,campaign_org_url,delivery_status,delivery_url,delivery_uid,delivery_error";
const csv = [
  header,
  'legacy-1,b1,2025-03-04 17:05:01.12+00,fill-out-form,abc123,S000033,Sen. Sanders,HEALTH CARE,"Insulin, prices","My mom pays ""$400"" a month",15,27,VT,0,Chittenden,democracy.io,,,,success,,,',
  "legacy-2,b1,2025-03-04 17:05:02+00,fill-out-form,,W000800,Rep. Welch,Veterans,Help vets,Body,9,4,VT,0,,democracy.io,,,,error,,,Field email: me@example.com rejected",
  'legacy-3,b2,2025-03-05 09:00:00+00,fill-out-form,,S000033,,,"",Text,0,4,VT,,,,,,,success,,,',
  ",b3,2025-03-05 09:00:00+00,fill-out-form,,S000033,,,,Text,0,4,VT,,,,,,,success,,,",
].join("\n");

describe("legacy import helpers", () => {
  it("parses psql CSV, telling NULL from empty strings", () => {
    const rows = parseCsv(csv);
    expect(rows).toHaveLength(4);
    expect(rows[0].subject).toBe("Insulin, prices");
    expect(rows[0].message_body).toBe('My mom pays "$400" a month');
    expect(rows[2].subject).toBe("");
    expect(rows[2].topic).toBeNull();
  });

  it("maps office topics and subjects to policy areas", () => {
    expect(policyAreaFor("HEALTH CARE", null)).toBe("pa-health");
    expect(policyAreaFor("Veterans", null)).toBe("pa-armed-forces-and-national-security");
    expect(policyAreaFor(null, "Stop the new tariffs")).toBe("pa-foreign-trade-and-international-finance");
    expect(policyAreaFor("Other", "hello")).toBeNull();
  });

  it("normalizes Postgres timestamps", () => {
    expect(isoTime("2025-03-04 17:05:01.12+00")).toBe("2025-03-04T17:05:01.120Z");
    expect(isoTime("nonsense")).toBeNull();
  });
});

describe("legacy import into D1", () => {
  let t: Awaited<ReturnType<typeof freshDb>>;
  beforeAll(async () => {
    t = await freshDb();
  });
  afterAll(async () => t?.dispose());

  it("imports only non-personal fields by default, and is safe to re-run", async () => {
    const db = t.db;
    const { statements, skipped } = insertStatements(parseCsv(csv), { withText: false });
    expect(skipped).toBe(1);
    for (let i = 0; i < 2; i++) for (const s of statements) await db.prepare(s).run();
    const rows = (
      await db
        .prepare("SELECT id, subject, message_body, request_ip_hash, delivery_error, issue_id, issue_checked, submitted_at FROM message_submissions WHERE id LIKE 'legacy-%' ORDER BY id")
        .all<Record<string, unknown>>()
    ).results;
    expect(rows).toHaveLength(3);
    for (const r of rows) {
      expect(r.subject).toBe("");
      expect(r.message_body).toBe("");
      expect(r.request_ip_hash).toBeNull();
      expect(r.delivery_error).toBeNull();
      expect(r.issue_checked).toBe(1);
    }
    expect(rows[0].issue_id).toBe("pa-health");
    expect(rows[0].submitted_at).toBe("2025-03-04T17:05:01.120Z");
  });
});
