import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { messageHistory } from "../app/lib/account.server";
import { freshDb, insertSubmission } from "./helpers/d1";

let db: D1Database;
let dispose: () => Promise<void>;

beforeAll(async () => {
  ({ db, dispose } = await freshDb());
  await db.prepare("INSERT INTO users (id, email) VALUES ('u1', 'a@example.test'), ('u2', 'b@example.test')").run();
});
afterAll(() => dispose());

describe("messageHistory", () => {
  it("marks offices that didn't get the message and keeps a stable order", async () => {
    const base = { user_id: "u1", batch_id: "b1", subject: "Mixed", submitted_at: "2026-12-11T09:00:00Z" };
    await insertSubmission(db, { ...base, bioguide_id: "S001150", recipient_name: "Sen. Adam Schiff", delivery_status: "error" });
    await insertSubmission(db, { ...base, bioguide_id: "P000145", recipient_name: "Sen. Alex Padilla", delivery_status: "success" });
    await insertSubmission(db, { ...base, bioguide_id: "K000397", recipient_name: "Rep. Young Kim", delivery_status: "captcha_needed" });
    await insertSubmission(db, { ...base, bioguide_id: "X000001", recipient_name: null, delivery_status: "queued" });
    await insertSubmission(db, { user_id: "u2", batch_id: "b2", bioguide_id: "S001150", recipient_name: "Sen. Adam Schiff", delivery_status: "success" });

    const { results } = await messageHistory(db, "u1");
    expect(results).toHaveLength(1);
    expect(results[0].recipients).toBe(
      "Rep. Young Kim (not sent: the office's \"are you a person\" check wasn't finished), " +
        "Sen. Adam Schiff (didn't go through), Sen. Alex Padilla, X000001 (sending)",
    );
  });

  it("lists newest sends first, with no marks when every office got it", async () => {
    await insertSubmission(db, { user_id: "u1", batch_id: "b3", subject: "Later", submitted_at: "2026-12-11T10:00:00Z", recipient_name: "Sen. Alex Padilla", delivery_status: "SUCCESS" });
    const { results } = await messageHistory(db, "u1");
    expect(results.map((r) => r.subject)).toEqual(["Later", "Mixed"]);
    expect(results[0].recipients).toBe("Sen. Alex Padilla");
  });
});
