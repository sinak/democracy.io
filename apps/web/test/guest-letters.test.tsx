import { afterAll, beforeAll, expect, it, vi } from "vitest";
import type { ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createMemoryRouter, RouterProvider } from "react-router";
import { LegislatorIndex } from "@dio/core";
import { freshDb, insertSubmission } from "./helpers/d1";
import { env } from "../app/lib/config.server";
import { setLegislatorDataForTest } from "../app/lib/legislators.server";
import { signValue, verifyValue } from "../app/lib/crypto.server";
import { consumeSignInToken, createSignInToken, sessionCookie } from "../app/lib/auth.server";
import { holdStatement } from "../app/lib/held-letters.server";
import { outbox } from "../app/lib/email.server";
import Sent, { loader as sent, action as updateReceipt } from "../app/routes/sent";
import SignIn, { loader as signIn, action as emailLink } from "../app/routes/sign-in";
import { action as verify } from "../app/routes/auth.verify";
import Welcome, { loader as welcome, action as chooseVisibility } from "../app/routes/welcome";
import { guestSendHeaders, guestSentCookie as guest, newReceipt, rememberGuestSend, saveLettersRef } from "../app/lib/receipts.server";
import Account, { loader as account, action as accountAction } from "../app/routes/account";

vi.mock("cloudflare:workers", () => ({ env: { SESSION_SECRET: "s".repeat(40) } }));

const secret = env.SESSION_SECRET!;
const origin = "https://democracy.io";
const browserTip = "Open the link in this browser so we can add your message. If your email app opens a different browser, copy the link into this one.";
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

function args(path: string, cookie = "", form?: Record<string, string>, site?: string) {
  const request = new Request(new URL(path, origin), {
    headers: { cookie, ...(site && { "Sec-Fetch-Site": site }) },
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

function render(page: React.ReactNode, path = "/") {
  const router = createMemoryRouter([{ path: new URL(path, origin).pathname, element: page }], { initialEntries: [path] });
  return renderToStaticMarkup(<RouterProvider router={router} />);
}

async function receipt(ids: string[], signedIn = false, status = "success") {
  const outcomes = ids.map((id) => ({ id, bioguideId: "Z000001", status, name: "Office" }));
  return "/sent?r=" + await signValue(secret, { kind: "receipt", outcomes, signedIn, campaign: null });
}

async function cookieFor(ids: string[], previous = "") {
  const request = new Request(origin, { headers: { cookie: previous } });
  const header = await rememberGuestSend(request, ids.map((submissionId) => ({
    submissionId, bioguideId: "Z000001", recipientName: "Office", status: "success",
  })), "guest@example.test");
  return header.split(";")[0];
}

interface Entry { ref: string; ids: string[]; exp: number; claimedBy?: string }

async function entries(cookie: string) {
  return (await verifyValue<{ sends: Entry[] }>(secret, await guest.parse(cookie)))!.sends;
}

async function signedCookie(sends: Entry[], kind = "guest-sent") {
  return (await guest.serialize(await signValue(secret, { kind, sends }))).split(";")[0];
}

async function destination(ids: string[], cookie: string) {
  const { saveHref } = await sent(args(await receipt(ids), cookie));
  expect(saveHref).toMatch(/^\/sign-in\?next=/);
  return new URL(saveHref!, origin).searchParams.get("next")!;
}

function owner(id: string) {
  return env.DB.prepare("SELECT user_id FROM message_submissions WHERE id = ?").bind(id).first("user_id");
}

async function accountHtml(path: string, cookie: string) {
  const data = await account(args(path, cookie));
  return render(<Account {...({ loaderData: data } as ComponentProps<typeof Account>)} />, path);
}

it("requires one live send covering every office on the receipt", async () => {
  const ids = ["first", "second"];
  const path = await receipt(ids);
  const cookie = await cookieFor(ids);
  const data = await sent(args(path, cookie));
  const html = render(<Sent {...({ loaderData: data } as ComponentProps<typeof Sent>)} />);
  expect(html).toContain('aria-labelledby="save-h"');
  expect(html).toContain("Sign in or create an account");
  expect(html.indexOf("Save this message to your account")).toBeGreaterThan(0);
  expect(html.indexOf("Save this message to your account")).toBeLessThan(html.indexOf("Ask a friend"));
  const partial = await cookieFor(["first"]);
  for (const other of ["", partial, await cookieFor(["second"], partial)]) {
    const fallback = await sent(args(path, other));
    expect(fallback.saveHref).toBeNull();
    const page = render(<Sent {...({ loaderData: fallback } as ComponentProps<typeof Sent>)} />);
    expect(page).toContain("Save time next time");
    expect(page).toContain("keeps a history of messages you send while signed in");
    expect(page).toContain("Already have an account?");
    expect(page).toMatch(/href="\/sign-in\?next=\/account"[^>]*>Sign in<\/a>/);
  }
  expect((await sent(args(await receipt(ids, false, "captcha_needed"), cookie))).saveHref).toBeNull();
  expect((await sent(args(path + "&embed=1", cookie))).saveHref).toBeNull();
  expect((await sent(args(await receipt(ids, true), cookie))).saveHref).toBeNull();
});

it("lets a guest save a letter when the only office didn't confirm receipt", async () => {
  const id = await insertSubmission(env.DB, { delivery_status: "error", delivery_error: "submitted_unconfirmed" });
  const outcomes = [{ submissionId: id, bioguideId: "S001150", recipientName: "Office", status: "error" as const, error: "submitted_unconfirmed" }];
  const headers = await guestSendHeaders(new Request(origin), outcomes, "guest@example.test");
  const cookie = headers?.["Set-Cookie"].split(";")[0];
  expect(cookie).toBeTruthy();
  const { saveHref } = await sent(args("/sent?r=" + await newReceipt(outcomes, null, false), cookie));
  expect(saveHref).toMatch(/^\/sign-in\?next=/);
  const next = new URL(saveHref!, origin).searchParams.get("next")!;
  const { session, userId } = await existingAccount();
  await redirected(account(args(next, session + "; " + cookie)));
  expect(await owner(id)).toBe(userId);
});

it.each(["error", "cancelled"])("shows only the general account card when every office is %s", async (status) => {
  const ids = ["a", "b"];
  const data = await sent(args(await receipt(ids, false, status), await cookieFor(ids)));
  const html = render(<Sent {...({ loaderData: data } as ComponentProps<typeof Sent>)} />);
  expect(html).toContain("Save time next time");
  expect(html).not.toContain("Save this message");
  expect(data.saveHref).toBeNull();
});

it("cannot attach letters when the sign-in email is opened in another browser", async () => {
  const address = email();
  await existingAccount(address);
  const id = await insertSubmission(env.DB);
  const cookie = await cookieFor([id]);
  const next = await destination([id], cookie);
  await emailLink(args("/sign-in", cookie, { email: address, next }));
  const link = new URL(outbox.messages!.at(-1)!.text.match(/https:\/\/\S+/)![0]);
  const auth = await redirected(verify(args(link.pathname, "", { token: link.searchParams.get("token")! })));
  const session = auth.cookie!.split(";")[0];
  expect(auth.path).toBe(next);
  const result = await redirected(account(args(auth.path, session)));
  expect(await owner(id)).toBeNull();
  expect(result.path).toBe("/account?saved=0");
  const html = await accountHtml(result.path, session);
  expect(html).toMatch(/role="status"[^>]*>You&#x27;re signed in, but we couldn&#x27;t add that message/);
  expect(html).toContain("This doesn&#x27;t change whether it was delivered. To add it, open the receipt in the browser you sent it from, within 6 hours of sending, and sign in there.");
});

it("does not store a submission ID or signed payload posted from a stale sign-in form", async () => {
  const id = await insertSubmission(env.DB);
  for (const value of [id, await signValue(secret, { ids: [id] })]) {
    const address = email();
    await emailLink(args("/sign-in", "", { email: address, next: "/account?save=" + value }));
    const row = await env.DB.prepare("SELECT redirect_to FROM sign_in_tokens WHERE email = ?").bind(address).first();
    expect(row).toEqual({ redirect_to: "/account?saved=0" });
  }
});

it("rejects another sender's save URL without disturbing the signed-in browser's own send", async () => {
  const { session } = await existingAccount();
  const foreign = await insertSubmission(env.DB);
  const own = await insertSubmission(env.DB);
  const path = await destination([foreign], await cookieFor([foreign]));
  const cookie = session + "; " + await cookieFor([own]);
  const result = await redirected(account(args(path, cookie)));
  expect(await owner(foreign)).toBeNull();
  expect(await owner(own)).toBeNull();
  expect(result).toEqual({ path: "/account?saved=0", cookie: null });
});

it.each(["cross-site", "same-site"])("refuses a %s GET even with the matching cookie", async (site) => {
  const { session } = await existingAccount();
  const id = await insertSubmission(env.DB);
  const cookie = await cookieFor([id]);
  const path = await destination([id], cookie);
  const result = await redirected(account(args(path, session + "; " + cookie, undefined, site)));
  expect(result).toEqual({ path: "/account?saved=0", cookie: null });
  expect(await owner(id)).toBeNull();
});

it.each(["same-origin", "none", undefined])("allows a GET with Sec-Fetch-Site %s during the grace hour without offering a new save", async (site) => {
  const { session, userId } = await existingAccount();
  const id = await insertSubmission(env.DB, { submitted_at: new Date(Date.now() - 6.5 * 3600_000).toISOString() });
  const ref = "d".repeat(32);
  const next = "/account?save=" + ref;
  const exp = Math.floor(Date.now() / 1000) - 1800;
  const cookie = await signedCookie([{ ref, ids: [id], exp }]);
  expect((await sent(args(await receipt([id]), cookie))).saveHref).toBeNull();
  expect((await signIn(args("/sign-in?next=" + encodeURIComponent(next), cookie))).saving).toBe(false);
  const result = await redirected(account(args(next, session + "; " + cookie, undefined, site)));
  expect(result.path).toBe("/account?saved=1");
  expect(await owner(id)).toBe(userId);
  expect(await entries(result.cookie!)).toEqual([{ ref, claimedBy: userId, ids: [], exp }]);
  const maxAge = Number(result.cookie!.match(/Max-Age=(\d+)/)?.[1]);
  expect(maxAge).toBeGreaterThanOrEqual(exp + 3600 - Math.floor(Date.now() / 1000));
  expect(maxAge).toBeLessThanOrEqual(1800);
});

it("ignores an empty receipt and an empty unclaimed entry", async () => {
  const { session } = await existingAccount();
  const ref = "e".repeat(32);
  const cookie = await signedCookie([{ ref, ids: [], exp: Math.floor(Date.now() / 1000) + 300 }]);
  expect(await saveLettersRef(new Request(origin, { headers: { cookie } }), [])).toBeNull();
  expect(await redirected(account(args("/account?save=" + ref, session + "; " + cookie))))
    .toEqual({ path: "/account?saved=0", cookie: null });
});

it.each([true, false])("skips cancelled holds when claiming (all cancelled: %s)", async (allCancelled) => {
  const { session, userId } = await existingAccount();
  const id = await insertSubmission(env.DB, { delivery_status: "error" });
  await (await holdStatement(env.DB, secret, id, { bio_id: "Z000001", fields: {}, campaign_tag: "test" })).run();
  const ids = allCancelled ? [id] : [id, await insertSubmission(env.DB)];
  const cookie = await cookieFor(ids);
  const path = await destination(ids, cookie);
  const url = await receipt(ids);
  const r = new URL(url, origin).searchParams.get("r")!;
  await redirected(updateReceipt(args(url, cookie, { r, intent: "cancel-held", id })));
  const result = await redirected(account(args(path, session + "; " + cookie)));
  expect(await owner(id)).toBeNull();
  expect(result.path).toBe(allCancelled ? "/account?saved=0" : "/account?saved=1");
  if (!allCancelled) {
    expect(await owner(ids[1])).toBe(userId);
    // A second tab with the pre-claim cookie: the cancelled letter stays unowned, but this is still "saved".
    expect((await redirected(account(args(path, session + "; " + cookie)))).path).toBe("/account?saved=1");
  }
});

it("won't save from the signed-in card to a different account than the one it named", async () => {
  const { session, userId } = await existingAccount();
  const other = await existingAccount();
  const id = await insertSubmission(env.DB);
  const cookie = await cookieFor([id]);
  const [{ ref }] = await entries(cookie);
  const result = await redirected(accountAction(args("/account", other.session + "; " + cookie, { intent: "save-guest", ref, account: userId })));
  expect(result.path).toBe("/account");
  expect(await owner(id)).toBeNull();
  expect((await redirected(accountAction(args("/account", session + "; " + cookie, { intent: "save-guest", ref, account: userId })))).path).toBe("/account?saved=1");
});

it("sends the signed-in card through /welcome before saving for an unfinished account", async () => {
  const login = (await consumeSignInToken(env.DB, await createSignInToken(env.DB, email(), null)))!;
  const session = (await sessionCookie.serialize(login.sessionToken)).split(";")[0];
  const id = await insertSubmission(env.DB);
  const cookie = await cookieFor([id]);
  const [{ ref }] = await entries(cookie);
  const result = await redirected(accountAction(args("/account", session + "; " + cookie, { intent: "save-guest", ref, account: login.user.id })));
  expect(result.path).toBe("/welcome?next=" + encodeURIComponent("/account?save=" + ref));
  expect(await owner(id)).toBeNull();
});

it("checks expiry and signature on the receipt, sign-in and account pages", async () => {
  const { session } = await existingAccount();
  const id = await insertSubmission(env.DB);
  const cookie = await cookieFor([id]);
  const [entry] = await entries(cookie);
  const next = "/account?save=" + entry.ref;
  const expired = await signedCookie([{ ...entry, exp: Math.floor(Date.now() / 1000) - 3600 }]);
  const altered = await guest.serialize("x" + await guest.parse(cookie));
  for (const other of ["", expired, altered, await signedCookie([entry], "copy"), await cookieFor(["different"])]) {
    expect((await sent(args(await receipt([id]), other))).saveHref).toBeNull();
    const login = await signIn(args("/sign-in?next=" + encodeURIComponent(next), other));
    expect(login.next).toBe(next);
    const html = render(<SignIn {...({ loaderData: login } as ComponentProps<typeof SignIn>)} />);
    expect(html).toContain("An account is optional");
    expect((await redirected(account(args(next, session + "; " + other)))).path).toBe("/account?saved=0");
  }
  expect(await owner(id)).toBeNull();
});

it("prunes expired batches, preserves existing deadlines and generates independent references", async () => {
  const now = Math.floor(Date.now() / 1000);
  const live = { ref: "b".repeat(32), ids: ["first"], exp: now + 120 };
  const prior = await signedCookie([{ ref: "a".repeat(32), ids: ["old"], exp: now - 3601 }, live]);
  const sends = await entries(await cookieFor(["next"], prior));
  expect(sends).toEqual([live, { ids: ["next"], ref: expect.stringMatching(/^[a-f0-9]{32}$/), exp: expect.any(Number) }]);
  expect(sends[1].exp).toBeGreaterThanOrEqual(now + 21600);
  expect(sends[1].exp).toBeLessThanOrEqual(Math.floor(Date.now() / 1000) + 21600);
  expect((await entries(await cookieFor(["next"])))[0].ref).not.toBe(sends[1].ref);
});

it("requires the signed-in POST to match a pending send in this browser", async () => {
  const { session, userId } = await existingAccount();
  const id = await insertSubmission(env.DB);
  const cookie = await cookieFor([id]);
  const [{ ref }] = await entries(cookie);
  const form = { intent: "save-guest", ref, account: userId };
  expect((await redirected(accountAction(args("/account", session, form)))).path).toBe("/account?saved=0");
  expect(await owner(id)).toBeNull();
  const result = await redirected(accountAction(args("/account", session + "; " + cookie, form)));
  expect(result.path).toBe("/account?saved=1");
  expect(await owner(id)).toBe(userId);
});

it("claims one send at a time and offers the remaining send directly to the signed-in visitor", async () => {
  const address = email();
  const { session, userId } = await existingAccount(address);
  const first = await insertSubmission(env.DB);
  const second = await insertSubmission(env.DB);
  const prior = { ref: "c".repeat(32), ids: [first], exp: Math.floor(Date.now() / 1000) + 900 };
  const cookie = await cookieFor([second], await signedCookie([prior]));
  const next = await destination([second], cookie);
  const saved = await redirected(account(args(next, session + "; " + cookie)));
  expect(saved.path).toBe("/account?saved=1");
  expect(await owner(second)).toBe(userId);
  expect(await owner(first)).toBeNull();
  const [, secondEntry] = await entries(cookie);
  expect(await entries(saved.cookie!)).toEqual([prior, { ...secondEntry, ids: [], claimedBy: userId }]);
  const updated = saved.cookie!.split(";")[0];
  expect((await redirected(account(args(next, session + "; " + updated)))).path).toBe("/account");
  const expiredMarker = await signedCookie([{ ref: secondEntry.ref, ids: [], claimedBy: userId, exp: Math.floor(Date.now() / 1000) - 3601 }]);
  expect((await redirected(account(args(next, session + "; " + expiredMarker)))).path).toBe("/account?saved=0");
  const other = await existingAccount();
  expect((await redirected(account(args(next, other.session + "; " + updated)))).path).toBe("/account?saved=0");
  expect((await sent(args(await receipt([second]), updated))).saveHref).toBeNull();
  expect((await signIn(args("/sign-in?next=" + encodeURIComponent(next), updated))).saving).toBe(false);
  const remaining = session + "; " + updated;
  const path = await receipt([first]);
  const data = await sent(args(path, remaining));
  expect(data.saveHref).toBeNull();
  const html = render(<Sent {...({ loaderData: data } as ComponentProps<typeof Sent>)} />);
  expect(html).toContain("Add this message to your account");
  expect(html).toContain("You sent this before signing in. Add it to the history for " + address + ".");
  expect(html).not.toContain('href="/account?save=');
  expect(html).toMatch(/<form (?=[^>]*method="post")[^>]*action="\/account"/);
  expect(html).toContain('name="intent" value="save-guest"');
  expect(html).toContain('name="ref" value="' + prior.ref + '"');
  expect(html).toContain('name="account" value="' + userId + '"');
  expect(html).toMatch(/<button [^>]*min-h-\[44px\][^>]*>Add this message<\/button>/);
  const added = await redirected(accountAction(args("/account", remaining, { intent: "save-guest", ref: prior.ref, account: userId })));
  expect(added.path).toBe("/account?saved=1");
  expect(await owner(first)).toBe(userId);
  expect((await sent(args(path, remaining))).saveAccount).toBeNull();
  expect((await redirected(account(args("/account?save=" + prior.ref, remaining)))).path).toBe("/account?saved=1");
});

it("only attaches listed, recent, unowned rows and never moves a claimed letter", async () => {
  const { session, userId } = await existingAccount();
  const other = await existingAccount();
  const recent = await insertSubmission(env.DB, { submitted_at: new Date(Date.now() - 6.5 * 3600_000).toISOString() });
  const old = await insertSubmission(env.DB, { submitted_at: new Date(Date.now() - 7.5 * 3600_000).toISOString() });
  const owned = await insertSubmission(env.DB, { user_id: other.userId });
  const omitted = await insertSubmission(env.DB);
  const ids = [recent, old, owned];
  const cookie = await cookieFor(ids);
  const path = await destination(ids, cookie);
  const saved = await redirected(account(args(path, session + "; " + cookie)));
  expect(saved.path).toBe("/account?saved=1");
  expect(await entries(saved.cookie!)).toMatchObject([{ ids: [], claimedBy: userId }]);
  for (const login of [session, other.session]) {
    const replay = await redirected(account(args(path, login + "; " + cookie)));
    expect(replay.path).toBe("/account?saved=0");
  }
  expect(await owner(recent)).toBe(userId);
  expect(await owner(owned)).toBe(other.userId);
  expect(await owner(old)).toBeNull();
  expect(await owner(omitted)).toBeNull();
});

it("hides a success notice with empty history", async () => {
  const { session } = await existingAccount();
  const html = await accountHtml("/account?saved=1", session);
  const forms = html.match(/<form [^>]*>/g) ?? [];
  expect(forms.length).toBeGreaterThan(0);
  for (const form of forms) expect(form).toContain('action="/account"');
  expect(html).toContain("Nothing yet");
  expect(html).not.toContain("We added the message");
});

it("omits the browser instructions for a normal sign-in even with a guest send", async () => {
  const cookie = await cookieFor(["first"]);
  const login = await signIn(args("/sign-in", cookie));
  const result = await emailLink(args("/sign-in", cookie, { email: email(), next: "/account" }));
  const page = render(<SignIn {...({ loaderData: login, actionData: result } as ComponentProps<typeof SignIn>)} />);
  expect(page).toContain("Check your email");
  expect(page).not.toContain(browserTip);
  expect(outbox.messages!.at(-1)!.text).not.toContain(browserTip);
  expect(outbox.messages!.at(-1)!.html).not.toContain(browserTip);
});

it("uses the minimal welcome header and save instructions only for the matching pending send", async () => {
  const login = (await consumeSignInToken(env.DB, await createSignInToken(env.DB, email(), null)))!;
  const session = (await sessionCookie.serialize(login.sessionToken)).split(";")[0];
  const cookie = await cookieFor(["first"]);
  const next = await destination(["first"], cookie);
  const path = "/welcome?next=" + encodeURIComponent(next);
  const line = "Choose an option to finish adding the message you just sent to your account.";
  async function page(jar: string) {
    const data = await welcome(args(path, jar));
    return render(<Welcome {...({ loaderData: data } as ComponentProps<typeof Welcome>)} />, path);
  }
  const saving = await page(session + "; " + cookie);
  expect(saving).toContain(line);
  expect(saving).toContain("Skip to content");
  expect(saving).not.toContain('aria-label="Main"');
  const normal = await page(session + "; " + await cookieFor(["second"]));
  expect(normal).not.toContain(line);
  expect(normal).toContain('aria-label="Main"');
});

it.each([true, false])("keeps one two-office message through sign-in and retry (new account: %s)", async (isNew) => {
  const address = email();
  if (!isNew) await existingAccount(address);
  const batch_id = crypto.randomUUID();
  const ids = [
    await insertSubmission(env.DB, { batch_id, recipient_name: "Office A" }),
    await insertSubmission(env.DB, { batch_id, recipient_name: "Office B", delivery_status: "queued" }),
  ];
  const browser = await cookieFor(ids);
  const { saveHref } = await sent(args(await receipt(ids), browser));
  expect(saveHref).toMatch(/^\/sign-in\?next=/);
  const login = await signIn(args(saveHref!, browser));
  const next = login.next;
  const form = render(<SignIn {...({ loaderData: login } as ComponentProps<typeof SignIn>)} />);
  expect(form).toContain("add the message you just sent to your account");
  const result = await emailLink(args(saveHref!, browser, { email: address, next }));
  const stored = await env.DB.prepare("SELECT redirect_to FROM sign_in_tokens WHERE email = ? AND used_at IS NULL").bind(address).first<string>("redirect_to");
  expect(stored).toMatch(/^\/account\?save=[0-9a-f]{32}$/);
  expect(stored).toBe(next);
  for (const id of ids) expect(stored).not.toContain(id);
  const retry = render(<SignIn {...({ loaderData: login, actionData: result } as ComponentProps<typeof SignIn>)} />);
  expect(retry).toContain(browserTip);
  expect(outbox.messages!.at(-1)!.text).toContain(browserTip);
  expect(outbox.messages!.at(-1)!.html).toContain(browserTip);
  expect(retry.match(/href="([^"]+)"[^>]*>try again<\/a>/)?.[1]).toBe(saveHref);
  const link = new URL(outbox.messages!.at(-1)!.text.match(/https:\/\/\S+/)![0]);
  expect(link.pathname).toBe("/auth/verify");
  expect([...link.searchParams.keys()]).toEqual(["token"]);
  const token = link.searchParams.get("token")!;
  const auth = await redirected(verify(args(link.pathname, "", { token })));
  expect(await verify(args(link.pathname, "", { token }))).toEqual({ error: true, next });
  const cookie = auth.cookie!.split(";")[0] + "; " + browser;
  let path = auth.path;
  if (isNew) {
    expect(path).toMatch(/^\/welcome\?next=/);
    const direct = await redirected(account(args(next.replace("/account?", "/account.data?_routes=account&"), cookie)));
    expect(direct.path).toBe(path);
    expect(direct.cookie).toBeNull();
    expect(await owner(ids[0])).toBeNull();
    const onboarding = await welcome(args(path, cookie));
    path = (await redirected(chooseVisibility(args(path, cookie, { next: onboarding.next, visibility: "private" })))).path;
  }
  expect(path).toBe(next);
  const saved = await redirected(account(args(path, cookie)));
  const data = await account(args(saved.path, cookie));
  expect(data.messages).toMatchObject([{ batch_id, recipients: "Office A, Office B (sending)" }]);
  expect(await accountHtml("/account", cookie)).not.toContain("We added the message");
  const html = render(<Account {...({ loaderData: data } as ComponentProps<typeof Account>)} />);
  expect(html).toMatch(/role="status"[^>]*>We added the message you just sent to your account\./);
});

it("keeps claimed holds cancellable from the receipt and removes remaining holds on account deletion", async () => {
  const { session: cookie } = await existingAccount();
  const ids: string[] = [];
  const batch_id = crypto.randomUUID();
  for (const bio_id of ["Z000001", "Z000002"]) {
    const id = await insertSubmission(env.DB, { batch_id, bioguide_id: bio_id, delivery_status: "error" });
    await (await holdStatement(env.DB, secret, id, { bio_id, fields: {}, campaign_tag: "test" })).run();
    ids.push(id);
  }
  const path = await receipt(ids);
  const browser = await cookieFor(ids);
  const { saveHref } = await sent(args(path, browser));
  const next = new URL(saveHref!, origin).searchParams.get("next")!;
  await redirected(account(args(next, cookie + "; " + browser)));
  const history = async () => (await account(args("/account", cookie))).messages[0].recipients;
  expect(await history()).toBe("Z000001 (waiting for a form fix), Z000002 (waiting for a form fix)");
  const r = new URL(path, origin).searchParams.get("r")!;
  await redirected(updateReceipt(args(path, cookie, { r, intent: "cancel-held", id: ids[0] })));
  expect(await history()).toBe("Z000001 (not sent: you cancelled it), Z000002 (waiting for a form fix)");
  await redirected(accountAction(args("/account", cookie, { intent: "delete", confirm: "delete" })));
  expect(await env.DB.prepare("SELECT count(*) FROM held_letters").first("count(*)")).toBe(0);
  expect(await env.DB.prepare("SELECT count(*) FROM message_submissions WHERE batch_id = ? AND user_id IS NULL").bind(batch_id).first("count(*)")).toBe(2);
});

it.each(["delete", "signout"])("clears a marker and a pending send alongside the session on %s", async (intent) => {
  const { session, userId } = await existingAccount();
  const first = await insertSubmission(env.DB);
  const second = await insertSubmission(env.DB);
  const browser = await cookieFor([second], await cookieFor([first]));
  const next = await destination([first], browser);
  const pending = await destination([second], browser);
  const claimed = await redirected(account(args(next, session + "; " + browser)));
  expect(await owner(first)).toBe(userId);
  const jar = new Map<string, string>();
  function apply(header: string) {
    const pair = header.split(";")[0];
    const name = pair.split("=")[0];
    if (header.includes("Max-Age=0")) jar.delete(name);
    else jar.set(name, pair);
  }
  const cookies = () => [...jar.values()].join("; ");
  apply(session);
  apply(claimed.cookie!);
  expect(await destination([second], claimed.cookie!)).toBe(pending);
  const response = await accountAction(args("/account", cookies(), { intent, confirm: "delete" })).catch((e) => e);
  expect(response.status).toBe(302);
  const headers: string[] = response.headers.getSetCookie();
  for (const name of ["dio_session", "__Host-dio_guest_sent"]) {
    const header = headers.find((h) => h.startsWith(name + "="));
    expect(header).toMatch(/; Max-Age=0(?:;|$)/);
    expect(header).toMatch(/; Path=\/(?:;|$)/);
  }
  headers.forEach(apply);
  expect(jar.size).toBe(0);
  apply((await existingAccount()).session);
  for (const path of [next, pending]) {
    expect((await redirected(account(args(path, cookies())))).path).toBe("/account?saved=0");
  }
  expect(await owner(first)).toBe(intent === "delete" ? null : userId);
  expect(await owner(second)).toBeNull();
});
