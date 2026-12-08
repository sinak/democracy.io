import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  cancelPendingSend,
  claimPendingSend,
  createPendingSend,
  finishPendingSend,
  readPendingSend,
  releasePendingSend,
  type PendingPayload,
} from "../app/lib/pending-sends.server";
import { freshDb } from "./helpers/d1";

let db: D1Database;
let dispose: () => Promise<void>;
beforeAll(async () => ({ db, dispose } = await freshDb()));
afterAll(() => dispose());

const payload: PendingPayload = {
  address: { address: "1 Main St", state: "CA", district: "40", components: {} } as PendingPayload["address"],
  bioguideIds: ["K000397"],
  subject: "Subject",
  message: "A message long enough.",
  campaignSlug: null,
  sender: { firstName: "Ana", lastName: "Lopez", email: "ana@example.com" },
  client: null,
};

describe("pending sends", () => {
  it("stores only a hash of the token and can be claimed exactly once", async () => {
    const { token } = await createPendingSend(db, payload);
    const raw = await db.prepare("SELECT token_hash FROM pending_sends").first<{ token_hash: string }>();
    expect(raw?.token_hash).not.toBe(token);
    expect((await readPendingSend(db, token)).status).toBe("ready");
    const [a, b] = await Promise.all([claimPendingSend(db, token), claimPendingSend(db, token)]);
    const claimed = a ?? b;
    expect([a, b].filter(Boolean)).toHaveLength(1);
    expect(claimed?.payload.sender.email).toBe("ana@example.com");
    expect((await readPendingSend(db, token)).status).toBe("used");
    // A failed send gives the link back so the person can try again.
    await releasePendingSend(db, claimed!.id);
    expect((await readPendingSend(db, token)).status).toBe("ready");
    const again = await claimPendingSend(db, token);
    expect(again).not.toBeNull();
    // The personal details are gone once the send finishes.
    await finishPendingSend(db, again!.id);
    expect((await readPendingSend(db, token)).status).toBe("used");
    expect((await db.prepare("SELECT payload FROM pending_sends").first<{ payload: string }>())?.payload).toBe("{}");
  });

  it("expires, and cancelling makes the link unusable", async () => {
    const old = await createPendingSend(db, payload, Date.now() - 25 * 3600_000);
    expect((await readPendingSend(db, old.token)).status).toBe("expired");
    expect(await claimPendingSend(db, old.token)).toBeNull();
    const c = await createPendingSend(db, payload);
    await cancelPendingSend(db, c.token);
    expect((await readPendingSend(db, c.token)).status).toBe("used");
    expect(await claimPendingSend(db, c.token)).toBeNull();
    expect((await readPendingSend(db, "nope")).status).toBe("missing");
  });
});
