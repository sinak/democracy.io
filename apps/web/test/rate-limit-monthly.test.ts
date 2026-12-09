import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hitMonthly, sweep } from "../app/lib/rate-limit.server";
import { freshDb } from "./helpers/d1";

let db: D1Database;
let dispose: () => Promise<void>;
beforeAll(async () => ({ db, dispose } = await freshDb()));
afterAll(async () => dispose());

describe("hitMonthly", () => {
  it("counts across the whole month, survives the daily sweep, and resets on the 1st", async () => {
    const dec2 = Date.UTC(2026, 11, 2, 10);
    const dec30 = Date.UTC(2026, 11, 30, 23);
    const jan1 = Date.UTC(2027, 0, 1, 0, 5);
    expect((await hitMonthly(db, "m", 2, dec2)).ok).toBe(true);
    await sweep(db, Date.UTC(2026, 11, 20));
    expect((await hitMonthly(db, "m", 2, dec30)).ok).toBe(true);
    expect((await hitMonthly(db, "m", 2, dec30)).ok).toBe(false);
    expect((await hitMonthly(db, "m", 2, jan1)).ok).toBe(true);
  });
});
