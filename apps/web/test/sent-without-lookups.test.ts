import { expect, it, vi } from "vitest";
import { sessionCookie } from "../app/lib/auth.server";
import { newReceipt } from "../app/lib/receipts.server";
import { loader } from "../app/routes/sent";

// A new Worker with every lookup down: no member list yet, and no database.
vi.mock("cloudflare:workers", () => {
  const down = async () => { throw new Error("database down"); };
  const statement = { bind: () => statement, all: down, first: down, run: down };
  return { env: { SESSION_SECRET: "x".repeat(40), DB: { prepare: () => statement } }, waitUntil: () => {} };
});

it("still shows a delivered letter's receipt when the lookups around it fail", async () => {
  vi.stubGlobal("fetch", async () => { throw new TypeError("network"); });
  const r = await newReceipt([{ submissionId: "one", bioguideId: "S000001", recipientName: "Sen. Test", status: "success" }], null, false);
  const request = new Request(`https://democracy.io/sent?r=${encodeURIComponent(r)}`, { headers: { cookie: (await sessionCookie.serialize("a".repeat(64))).split(";")[0] } });
  const data = await loader({ request } as never);
  expect(data.result.outcomes).toMatchObject([{ name: "Sen. Test", status: "success" }]);
  vi.unstubAllGlobals();
});
