import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { consumeSignInToken, createSignInToken, deleteAccount, pagePath, requireUser, safeRedirect, signInTokenRedirect, userFromSessionToken } from "../app/lib/auth.server";
import { freshDb, insertSubmission } from "./helpers/d1";

let db: D1Database;
let dispose: () => Promise<void>;
beforeAll(async () => ({ db, dispose } = await freshDb()));
afterAll(() => dispose());

describe("email sign-in", () => {
  it("creates the user on first use, works once, and starts a session", async () => {
    const token = await createSignInToken(db, "Jo@Example.com", "/write?a=1");
    const stored = await db.prepare("SELECT token_hash FROM sign_in_tokens").first<{ token_hash: string }>();
    expect(stored?.token_hash).not.toBe(token); // only the hash is stored
    const r = await consumeSignInToken(db, token);
    expect(r?.isNew).toBe(true);
    expect(r?.user.email).toBe("jo@example.com");
    expect(r?.redirectTo).toBe("/write?a=1");
    expect(await consumeSignInToken(db, token)).toBeNull();
    expect((await userFromSessionToken(db, r!.sessionToken))?.id).toBe(r!.user.id);
    expect(await userFromSessionToken(db, "nope")).toBeNull();

    const again = await consumeSignInToken(db, await createSignInToken(db, "jo@example.com", null));
    expect(again?.isNew).toBe(false);
    expect(again?.user.id).toBe(r!.user.id);
  });

  it("rejects expired links and expired sessions", async () => {
    const t0 = Date.now();
    const token = await createSignInToken(db, "late@example.com", null, t0);
    expect(await consumeSignInToken(db, token, t0 + 31 * 60_000)).toBeNull();
    const ok = await consumeSignInToken(db, await createSignInToken(db, "late@example.com", null, t0), t0);
    expect(await userFromSessionToken(db, ok!.sessionToken, t0 + 31 * 86400_000)).toBeNull();
  });

  it("only redirects within the site", () => {
    expect(safeRedirect("https://evil.example")).toBe("/account");
    expect(safeRedirect("//evil.example")).toBe("/account");
    expect(safeRedirect("/\\evil.example")).toBe("/account");
    expect(safeRedirect("/c/thing")).toBe("/c/thing");
    // Browsers drop tabs and newlines: "/\t/evil.example" would load evil.example.
    expect(safeRedirect("/\t/evil.example")).toBe("/account");
    expect(safeRedirect(decodeURIComponent("/%0A/evil.example"))).toBe("/account");
    expect(safeRedirect("/\u007f")).toBe("/account");
  });

  it("remembers where a used or expired link was going", async () => {
    const t0 = Date.now();
    const token = await createSignInToken(db, "again@example.com", "/campaigns/new?topic=x", t0);
    await consumeSignInToken(db, token, t0 + 31 * 60_000);
    expect(await signInTokenRedirect(db, token)).toBe("/campaigns/new?topic=x");
    const used = await createSignInToken(db, "again@example.com", "/c/cause", t0);
    await consumeSignInToken(db, used, t0);
    expect(await signInTokenRedirect(db, used)).toBe("/c/cause");
    expect(await signInTokenRedirect(db, "0".repeat(64))).toBeNull();
  });

  // Reported 2026-12-11: "Start a campaign" while signed out, sign in, pick a
  // profile setting, Continue: "Page not found" at /campaigns/new.data.
  it("sends people back to the page they asked for, not a data URL", async () => {
    const signedOut = async (url: string) => {
      try {
        await requireUser(db, new Request(url));
      } catch (res) {
        return new URL((res as Response).headers.get("Location")!, "https://democracy.io").searchParams.get("next");
      }
      throw new Error("expected a redirect to sign in");
    };
    // A click on a link: the loader runs for the data URL.
    expect(await signedOut("https://democracy.io/campaigns/new.data")).toBe("/campaigns/new");
    expect(await signedOut("https://democracy.io/campaigns/new.data?topic=climate&_routes=root%2Croutes%2Fcampaigns-new")).toBe("/campaigns/new?topic=climate");
    expect(await signedOut("https://democracy.io/c/my-cause/edit.data?_routes=routes%2Fcampaign-edit")).toBe("/c/my-cause/edit");
    expect(await signedOut("https://democracy.io/_.data?index")).toBe("/");
    // A page load: unchanged.
    expect(await signedOut("https://democracy.io/account?tab=letters")).toBe("/account?tab=letters");

    // Links and welcome pages made before the fix still land on the page.
    expect(safeRedirect("/campaigns/new.data")).toBe("/campaigns/new");
    expect(safeRedirect("/campaigns/new.data?topic=climate")).toBe("/campaigns/new?topic=climate");
    expect(safeRedirect("/_.data")).toBe("/");
    expect(safeRedirect("//_.data")).toBe("/account");
    expect(pagePath("/write?a=b%20c#join")).toBe("/write?a=b%20c#join");
    expect(pagePath("/topics?index=x&index")).toBe("/topics?index=x");
  });

  it("deletes an account and everything personal tied to it", async () => {
    const r = await consumeSignInToken(db, await createSignInToken(db, "gone@example.com", null));
    const uid = r!.user.id;
    await db.prepare("INSERT INTO about_facts (id, user_id, text) VALUES ('f1', ?, 'Teacher')").bind(uid).run();
    await db.prepare("INSERT INTO saved_details (user_id, first_name) VALUES (?, 'Gone')").bind(uid).run();
    const msg = await insertSubmission(db, { user_id: uid, is_public: 1, public_signature: "Gone, Ohio" });
    await deleteAccount(db, uid);
    for (const t of ["users WHERE id", "profiles WHERE user_id", "sessions WHERE user_id", "about_facts WHERE user_id", "saved_details WHERE user_id"]) {
      const row = await db.prepare(`SELECT count(*) AS n FROM ${t} = ?`).bind(uid).first<{ n: number }>();
      expect(row?.n, t).toBe(0);
    }
    const m = await db.prepare("SELECT user_id, is_public, public_signature FROM message_submissions WHERE id = ?").bind(msg).first();
    expect(m).toEqual({ user_id: null, is_public: 0, public_signature: null });
  });
});
