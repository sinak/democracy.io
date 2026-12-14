import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { unstable_readConfig } from "wrangler";
import { WEEKLY_DIGEST_CRON } from "../app/lib/cron";

const configPath = join(import.meta.dirname, "..", "wrangler.jsonc");

describe("cron schedules", () => {
  const crons = unstable_readConfig({ config: configPath }).triggers.crons ?? [];

  it("runs the weekly digest on the schedule the code checks for", () => {
    expect(crons).toContain(WEEKLY_DIGEST_CRON);
  });

  it("names weekdays, since Cloudflare numbers them from 1 = Sunday", () => {
    for (const cron of crons) {
      const weekday = cron.trim().split(/\s+/)[4] ?? "*";
      expect(weekday, cron).not.toMatch(/\d/);
    }
    expect(WEEKLY_DIGEST_CRON.split(/\s+/)[4]).toBe("MON");
  });

  it("keeps staging without the digest", () => {
    const staging = unstable_readConfig({ config: configPath, env: "staging" }).triggers.crons ?? [];
    expect(staging).not.toContain(WEEKLY_DIGEST_CRON);
  });
});
