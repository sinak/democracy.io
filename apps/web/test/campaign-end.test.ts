import { describe, it, expect } from "vitest";
import { zonedToUtc, utcToZonedInput } from "../app/lib/campaign-end";
describe("campaign end times", () => {
  it("handles daylight saving changes and zones without one", () => {
    expect(zonedToUtc("2026-03-08T02:30", "America/New_York")).toBe(null);
    expect(zonedToUtc("2026-03-08T03:30", "America/New_York")).toBe("2026-03-08T07:30:00.000Z");
    expect(zonedToUtc("2026-03-08T01:30", "America/New_York")).toBe("2026-03-08T06:30:00.000Z");
    expect(zonedToUtc("2026-11-01T01:30", "America/New_York")).toBe("2026-11-01T05:30:00.000Z");
    expect(zonedToUtc("2026-12-18T17:00", "America/Chicago")).toBe("2026-12-18T23:00:00.000Z");
    expect(zonedToUtc("2026-07-01T17:00", "America/Phoenix")).toBe("2026-07-02T00:00:00.000Z");
    expect(utcToZonedInput("2026-11-01T06:30:00.000Z", "America/New_York")).toBe("2026-11-01T01:30");
  });
});
