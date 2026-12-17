import { afterAll, beforeAll, expect, it, vi } from "vitest";
import type { ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createCookie, createMemoryRouter, RouterProvider } from "react-router";
import { LegislatorIndex } from "@dio/core";
import { freshDb, insertSubmission } from "./helpers/d1";
import { env } from "../app/lib/config.server";
import { setLegislatorDataForTest } from "../app/lib/legislators.server";
import { signValue, verifyValue } from "../app/lib/crypto.server";
import { consumeSignInToken, createSignInToken, deleteAccount, sessionCookie } from "../app/lib/auth.server";
import { holdStatement } from "../app/lib/held-letters.server";
import { outbox } from "../app/lib/email.server";
import Sent, { loader as sent, action as updateReceipt } from "../app/routes/sent";
import SignIn, { loader as signIn, action as emailLink } from "../app/routes/sign-in";
import { action as verify } from "../app/routes/auth.verify";
import { loader as welcome, action as chooseVisibility } from "../app/routes/welcome";
import Account, { loader as account } from "../app/routes/account";

vi.mock("cloudflare:workers", () => ({ env: { SESSION_SECRET: "s".repeat(40) } }));

const secret = env.SESSION_SECRET!;
const origin = "https://democracy.io";
const guest = createCookie("dio_guest_sent");
const email = () => [crypto.randomUUID(), "example.test"].join("@");
let dispose: () => Promise<void>;
async function existingAccount(address = email()) {
  const login = (await consumeSignInToken(env.DB, await createSignInToken(env.DB, address, null)))!;
  await env.DB.prepare("UPDATE profiles SET visibility = 'private' WHERE user_id = ?").bind(login.user.id).run();
  return { userId: login.user.id, session: (await sessionCookie.serialize(login.sessionToken)).split(";")[0] };
}

beforeAll(async () => {
  const local = await freshDb();
  env.DB = local.db;
  dispose = local.dispose;
  setLegislatorDataForTest(LegislatorIndex.fromRaw([]));
  outbox.messages = [];
});
afterAll(async () => {
  outbox.messages = null;
  await dispose();
});

function args(path: string, cookie = "", form?: Record<string, string>) {
  const request = new Request(new URL(path, origin), {
    headers: { cookie },
    ...(form && { method: "POST", body: new URLSearchParams(form) }),
  });
  return { request } as never;
}

async function redirected(promise: Promise<unknown>) {
  const response = await promise.catch((e) => e);
  expect(response).toBeInstanceOf(Response);
  expect(response.status).toBe(302);
  return { path: response.headers.get("Location") as string, cookie: response.headers.get("Set-Cookie") as string | null };
}

function render(page: React.ReactNode) {
  const router = createMemoryRouter([{ path: "/", element: page }]);
  return renderToStaticMarkup(<RouterProvider router={router} />);
}

async function receipt(ids: string[], signedIn = false) {
  const outcomes = ids.map((id) => ({ id, bioguideId: "Z000001", status: "success", name: "Office" }));
  return "/sent?r=" + await signValue(secret, { kind: "receipt", outcomes, signedIn, campaign: null });
}

async function cookieFor(ids: string[], kind = "guest-sent", ttl = 21600) {
  return (await guest.serialize(await signValue(secret, { kind, ids }, ttl))).split(";")[0];
}

it("offers to save only the intersection of the guest browser and this receipt", async () => {
  const { session } = await existingAccount();
  const path = await receipt(["shared", "receipt-only"]);
  const cookie = await cookieFor(["cookie-only", "shared"]);
  const data = await sent(args(path, cookie));
  const next = new URL(data.saveHref!, origin).searchParams.get("next")!;
  expect(next).toMatch(/^\/account\?save=/);
  const token = new URL(next, origin).searchParams.get("save");
  expect(await verifyValue(secret, token)).toEqual({ kind: "save-letters", ids: ["shared"] });
  expect(await verifyValue(secret, token, Date.now() + 21_601_000)).toBeNull();

  for (const other of ["", await cookieFor(["other"]), await cookieFor(["shared"], "copy"), await cookieFor(["shared"], "guest-sent", -1)]) {
    const fallback = await sent(args(path, other));
    expect(fallback.saveHref).toBeNull();
    const html = render(<Sent {...({ loaderData: fallback } as ComponentProps<typeof Sent>)} />);
    expect(html).toContain("Save time next time");
    expect(html).toContain('href="/sign-in?next=/account"');
  }
  const waiting = await signValue(secret, { kind: "receipt", outcomes: [{ id: "shared", bioguideId: "Z000001", status: "captcha_needed" }], signedIn: false });
  expect((await sent(args("/sent?r=" + waiting, cookie))).saveHref).toBeNull();
  expect((await sent(args(path + "&embed=1", cookie))).saveHref).toBeNull();
  expect((await sent(args(await receipt(["shared"], true), cookie))).saveHref).toBeNull();
  expect((await sent(args(path, cookie + "; " + session))).saveHref).toBeNull();
});

it("only attaches listed, recent, unowned rows and never moves a claimed letter", async () => {
  const { session, userId } = await existingAccount();
  const other = await existingAccount();
  const recent = await insertSubmission(env.DB, { submitted_at: new Date(Date.now() - 6.5 * 3600_000).toISOString() });
  const old = await insertSubmission(env.DB, { submitted_at: new Date(Date.now() - 7.5 * 3600_000).toISOString() });
  const owned = await insertSubmission(env.DB, { user_id: other.userId });
  const omitted = await insertSubmission(env.DB);
  const path = "/account?save=" + await signValue(secret, { kind: "save-letters", ids: [recent, old, owned] });
  const saved = await redirected(account(args(path, session)));
  expect(saved.path).toBe("/account?saved=1");
  expect(saved.cookie).toMatch(/^dio_guest_sent=.*Max-Age=0/);
  expect((await redirected(account(args(path, session)))).path).toBe("/account");
  const replay = await redirected(account(args(path, other.session)));
  expect(replay).toEqual({ path: "/account", cookie: null });
  const owner = (id: string) => env.DB.prepare("SELECT user_id FROM message_submissions WHERE id = ?").bind(id).first("user_id");
  expect(await owner(recent)).toBe(userId);
  expect(await owner(owned)).toBe(other.userId);
  expect(await owner(old)).toBeNull();
  expect(await owner(omitted)).toBeNull();
});

it("silently drops expired, altered and unrelated signed values, even ones with matching ids", async () => {
  const { session } = await existingAccount();
  const id = await insertSubmission(env.DB);
  const value = { kind: "save-letters", ids: [id] };
  for (const token of [
    await signValue(secret, value, -1),
    "x" + await signValue(secret, value),
    await signValue(secret, { ...value, kind: "copy" }),
    await signValue(secret, { ...value, kind: "guest-sent" }),
    await signValue(secret, { state: "IL", district: "4" }),
    new URL(await receipt([id]), origin).searchParams.get("r"),
  ]) {
    expect(await redirected(account(args("/account?save=" + token, session)))).toEqual({ path: "/account", cookie: null });
  }
  expect(await env.DB.prepare("SELECT user_id FROM message_submissions WHERE id = ?").bind(id).first("user_id")).toBeNull();
});

it.each([true, false])("keeps one two-office message through sign-in and retry (new account: %s)", async (isNew) => {
  const address = email();
  if (!isNew) await existingAccount(address);
  const batch_id = crypto.randomUUID();
  const ids = [
    await insertSubmission(env.DB, { batch_id, recipient_name: "Office A" }),
    await insertSubmission(env.DB, { batch_id, recipient_name: "Office B", delivery_status: "queued" }),
  ];
  const { saveHref } = await sent(args(await receipt(ids), await cookieFor(ids)));
  expect(saveHref).toMatch(/^\/sign-in\?next=/);
  const login = await signIn(args(saveHref!));
  const next = login.next;
  const form = render(<SignIn {...({ loaderData: login } as ComponentProps<typeof SignIn>)} />);
  expect(form).toContain("add the message you just sent to your account");
  const result = await emailLink(args(saveHref!, "", { email: address, next }));
  const retry = render(<SignIn {...({ loaderData: login, actionData: result } as ComponentProps<typeof SignIn>)} />);
  expect(retry.match(/href="([^"]+)"[^>]*>try again<\/a>/)?.[1]).toBe(saveHref);
  const link = new URL(outbox.messages!.at(-1)!.text.match(/https:\/\/\S+/)![0]);
  expect(link.pathname).toBe("/auth/verify");
  expect([...link.searchParams.keys()]).toEqual(["token"]);
  const token = link.searchParams.get("token")!;
  const auth = await redirected(verify(args(link.pathname, "", { token })));
  expect(await verify(args(link.pathname, "", { token }))).toEqual({ error: true, next });
  const cookie = auth.cookie!.split(";")[0];
  let path = auth.path;
  if (isNew) {
    expect(path).toMatch(/^\/welcome\?next=/);
    const onboarding = await welcome(args(path, cookie));
    path = (await redirected(chooseVisibility(args(path, cookie, { next: onboarding.next, visibility: "private" })))).path;
  }
  expect(path).toBe(next);
  const saved = await redirected(account(args(path, cookie)));
  const data = await account(args(saved.path, cookie));
  expect(data.messages).toMatchObject([{ batch_id, recipients: "Office A, Office B (sending)" }]);
  expect((await account(args("/account", cookie))).messageAdded).toBe(false);
  const html = render(<Account {...({ loaderData: data } as ComponentProps<typeof Account>)} />);
  expect(html).toMatch(/role="status"[^>]*>We added the message you just sent to your account\./);
});

it("keeps claimed holds cancellable from the receipt and removes remaining holds on account deletion", async () => {
  const { userId, session: cookie } = await existingAccount();
  const ids: string[] = [];
  const batch_id = crypto.randomUUID();
  for (const bio_id of ["Z000001", "Z000002"]) {
    const id = await insertSubmission(env.DB, { batch_id, bioguide_id: bio_id, delivery_status: "error" });
    await (await holdStatement(env.DB, secret, id, { bio_id, fields: {}, campaign_tag: "test" })).run();
    ids.push(id);
  }
  const path = await receipt(ids);
  const { saveHref } = await sent(args(path, await cookieFor(ids)));
  const next = new URL(saveHref!, origin).searchParams.get("next")!;
  await redirected(account(args(next, cookie)));
  const history = async () => (await account(args("/account", cookie))).messages[0].recipients;
  expect(await history()).toBe("Z000001 (waiting for a form fix), Z000002 (waiting for a form fix)");
  const r = new URL(path, origin).searchParams.get("r")!;
  await redirected(updateReceipt(args(path, cookie, { r, intent: "cancel-held", id: ids[0] })));
  expect(await history()).toBe("Z000001 (not sent: you cancelled it), Z000002 (waiting for a form fix)");
  await deleteAccount(env.DB, userId);
  expect(await env.DB.prepare("SELECT count(*) FROM held_letters").first("count(*)")).toBe(0);
  expect(await env.DB.prepare("SELECT count(*) FROM message_submissions WHERE batch_id = ? AND user_id IS NULL").bind(batch_id).first("count(*)")).toBe(2);
});
