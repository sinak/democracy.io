import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import type { ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createMemoryRouter, RouterProvider } from "react-router";
import { LegislatorIndex } from "@dio/core";
import { freshDb } from "./helpers/d1";
import { withForeignDefaults } from "./helpers/foreign-defaults";
import { env } from "../app/lib/config.server";
import { setLegislatorDataForTest } from "../app/lib/legislators.server";
import { consumeSignInToken, createSignInToken, sessionCookie } from "../app/lib/auth.server";
import { createCampaign, getCampaignById, parseCampaignForm, setStatus } from "../app/lib/campaigns.server";
import { signValue, verifyValue } from "../app/lib/crypto.server";
import { messageHistory } from "../app/lib/account.server";
import { outbox } from "../app/lib/email.server";
import { CampaignForm, EMPTY_CAMPAIGN } from "../app/components/campaign-form";
import Write, { action as write, loader as writeLoader } from "../app/routes/write";
import Sent, { loader as sentLoader } from "../app/routes/sent";
import { action as confirm } from "../app/routes/confirm";
import { action as accountAction } from "../app/routes/account";
import { guestSentCookie as guest } from "../app/lib/receipts.server";
import { createPendingSend, readPendingSend } from "../app/lib/pending-sends.server";
import Copy, { loader as copyLoader } from "../app/routes/copy";

vi.mock("cloudflare:workers", () => ({ waitUntil: () => {}, env: { SESSION_SECRET: "x".repeat(40), RELAY_SECRET: "y".repeat(40), RELAY_URL: "https://relay.test" } }));

let dispose: () => Promise<void>;
const email = [crypto.randomUUID(), "example.test"].join("@");
const subject = "Action for [STATE] from [MEMBER]";
const letter = "Please support schools across [STATE] in the [CHAMBER], [MEMBER].";
const delivered = new Map<string, string>();
let fills = 0;
let deliveryStatus = "success";
let cookie: string;
let address: string;
beforeAll(async () => {
  const local = await freshDb();
  env.DB = local.db;
  dispose = local.dispose;
  const offices = [["rep", "Z000001", "C"], ["sen", "Z000002", "B"], ["sen", "B001243", "D"]] as const;
  setLegislatorDataForTest(LegislatorIndex.fromRaw(offices.map(([type, bioguide, last]) => ({
    id: { bioguide },
    name: { first: "A", last },
    terms: [{ type, state: "IL", district: 4, start: "2020-01-01", end: "2099-01-01" }],
  }))));
  const session = (await consumeSignInToken(env.DB, await createSignInToken(env.DB, email, null)))!;
  cookie = (await sessionCookie.serialize(session.sessionToken)).split(";")[0];
  address = await signValue(env.SESSION_SECRET!, { state: "IL", district: "4", address: "test", components: { cityName: "City", stateAbbreviation: "IL" } });
  for (const title of ["Campaign with step", "Campaign without step", "Revised campaign"]) {
    const form = new FormData();
    for (const [key, value] of Object.entries({ title, subject, letter, allowStories: "on" })) form.set(key, value);
    if (title === "Campaign with step") form.set("nextStepUrl", "https://example.org/more");
    const { id } = await createCampaign(env.DB, session.user, parseCampaignForm(form));
    await setStatus(env.DB, (await getCampaignById(env.DB, id))!, "published");
  }
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (String(url).endsWith("/retrieve-form-elements")) {
      const entry = { required_actions: [{ value: "$MESSAGE", maxlength: 2000 }] };
      return Response.json({ Z000001: entry, Z000002: entry, B001243: entry });
    }
    if (!String(url).endsWith("/fill-out-form")) throw new Error("Unexpected service");
    fills++;
    const { bio_id, fields } = JSON.parse(String(init.body));
    if (bio_id === "B001243") return Response.json({ status: "error", message: "An error has occurred while filling out the remote form." });
    delivered.set(bio_id, fields.$MESSAGE);
    return Response.json({ status: deliveryStatus });
  });
});
beforeEach(async () => {
  // Each case sends the same fixture letter, from the same address, as a fresh send.
  await env.DB.batch(["send_claims", "rate_limits"].map((table) => env.DB.prepare(`DELETE FROM ${table}`)));
  outbox.messages = [];
  deliveryStatus = "success";
  fills = 0;
  delivered.clear();
});
afterAll(() => {
  vi.unstubAllGlobals();
  outbox.messages = null;
  dispose();
});

function render(page: React.ReactNode) {
  const router = createMemoryRouter([{ path: "/", element: page }]);
  return renderToStaticMarkup(<RouterProvider router={router} />);
}

async function send(slug: string, signedIn: boolean, embed = false, to = ["Z000001", "Z000002"]) {
  const body = new FormData();
  const values = { a: address, c: slug, firstName: "First", lastName: "Last", email, mode: "own", subject, message: letter, copy: "on" };
  for (const [key, value] of Object.entries(values)) body.set(key, value);
  for (const id of to) body.append("to", id);
  const request = new Request("https://democracy.io/write" + (embed ? "?embed=1" : ""), { method: "POST", body, headers: signedIn ? { cookie } : {} });
  const response = await write({ request } as never).catch((e) => e);
  expect(response).toBeInstanceOf(Response);
  expect(response.status).toBe(302);
  const receipt = new URL(response.headers.get("Location"), request.url);
  expect(receipt.pathname).toBe("/sent");
  const payload = await verifyValue(env.SESSION_SECRET!, receipt.searchParams.get("r"));
  expect(payload).not.toHaveProperty("email");
  expect(payload).not.toHaveProperty("subject");
  const setCookie = response.headers.get("Set-Cookie");
  if (signedIn || embed || deliveryStatus === "error") expect(setCookie).toBeNull();
  else {
    expect(setCookie).toMatch(/^__Host-dio_guest_sent=/);
    expect(setCookie).not.toMatch(/;\s*domain=/i);
    for (const attr of ["HttpOnly", "Secure", "SameSite=Lax", "Path=/", "Max-Age=25200"]) expect(setCookie.split("; ")).toContain(attr);
  }
  const data = await sentLoader({ request: new Request(receipt, { headers: { cookie: setCookie?.split(";")[0] ?? "" } }) } as never);
  return render(<Sent {...({ loaderData: data } as ComponentProps<typeof Sent>)} />);
}

it("keeps US thousands separators in the initial write page character count", async () => {
  const request = new Request(`https://democracy.io/write?a=${address}`);
  const data = await writeLoader({ request } as never);
  // A browser set to German would print 1.936 here if the count used the default locale.
  const html = await withForeignDefaults(() => render(<Write {...({ loaderData: data } as ComponentProps<typeof Write>)} />));
  const count = html.match(/id="msg-count"[^>]*>([^<]+)/)?.[1];
  expect(count).toMatch(/^0 of 1,\d{3} characters\.$/);
});

it("keeps the sender's address in an element of its own", async () => {
  const request = new Request(`https://democracy.io/write?a=${address}`);
  const data = await writeLoader({ request } as never);
  const html = render(<Write {...({ loaderData: data } as ComponentProps<typeof Write>)} />);
  // iPhones link a ZIP code like 02109-9998 as a phone number. React allows that only where the address is an
  // element's whole content; beside other elements it rebuilds the page and drops what was typed (triage #94).
  expect(data.address.label).toBe("test");
  expect(html).toMatch(/<(\w+)[^>]*>test<\/\1>/);
});

it("previews the first office, sends both filled letters and emails the signed first letter", async () => {
  const request = new Request(`https://democracy.io/write?a=${address}&c=campaign-with-step`);
  const data = await writeLoader({ request } as never);
  const preview = render(<Write {...({ loaderData: data } as ComponentProps<typeof Write>)} />);
  expect(preview).toContain("Please support schools across Illinois in the U.S. House of Representatives, Representative C.");
  const html = await send("campaign-with-step", true);
  const first = "Dear Representative C,\n\nPlease support schools across Illinois in the U.S. House of Representatives, Representative C.";
  const signature = "\n\nSincerely,\nFirst Last\nCity, IL";
  expect(delivered.get("Z000001")).toBe(first + signature);
  expect(delivered.get("Z000002")).toBe("Dear Senator B,\n\nPlease support schools across Illinois in the U.S. Senate, Senator B." + signature);
  const copy = outbox.messages![0];
  expect(copy.text).toContain("Subject: Action for Illinois from Representative C\n\n" + first + signature);
  expect(copy.text).toContain("Senator B gets the same letter");
  expect(copy.html).toContain("Sincerely,<br>First Last<br>City, IL");
  const rows = await env.DB.prepare("SELECT subject, message_body, personalization FROM message_submissions WHERE user_id IS NOT NULL ORDER BY bioguide_id").all();
  expect(rows.results).toEqual([
    { subject: "Action for Illinois from Representative C", message_body: first, personalization: "written" },
    { subject: "Action for Illinois from Senator B", message_body: "Dear Senator B,\n\nPlease support schools across Illinois in the U.S. Senate, Senator B.", personalization: "written" },
  ]);
  expect(html).toContain('href="https://example.org/more"');
  expect(html).toContain('target="_blank" rel="noopener noreferrer"');
  expect(html).toContain("Learn more");
  expect(html).toContain("Delivered");
  expect(html.indexOf("Delivered")).toBeLessThan(html.indexOf("Learn more"));
  expect(html).toContain("Added by the campaign organizer");
  expect(html).toContain("example.org");
  expect(html).toContain("a site Democracy.io doesn");
});

it("keeps guest links opaque and shows the first filled letter with a signature note, without an unset next step", async () => {
  const html = await send("campaign-without-step", false);
  expect(html).not.toContain("Added by the campaign organizer");
  expect(html).not.toContain("Learn more");
  expect(html).toContain("Save this message to your account");
  expect(html).toContain('href="/sign-in?next=%2Faccount%3Fsave%3D');
  const emailCopy = outbox.messages![0];
  expect(emailCopy.text).not.toMatch(/Please support|Action for|First Last/);
  const url = new URL(emailCopy.text.match(/https:\/\/[^\s]+/)![0]);
  expect(await verifyValue(env.SESSION_SECRET!, url.searchParams.get("t"))).toEqual({ kind: "copy", ids: [expect.any(String), expect.any(String)] });
  const data = await copyLoader({ request: new Request(url) } as never);
  const page = render(<Copy {...({ loaderData: data } as ComponentProps<typeof Copy>)} />);
  expect(page).toContain("Action for Illinois from Representative C");
  expect(page).toContain("Dear Representative C,\n\nPlease support schools across Illinois in the U.S. House of Representatives, Representative C.");
  expect(page).toContain("Signed with your name, city and state.");
  expect(page).toContain("Senator B gets the same letter");
  expect(page).not.toContain("First Last");
});

it("leaves non-campaign brackets literal, records no category and shows no organizer button", async () => {
  const html = await send("", false);
  expect(html).not.toContain("Added by the campaign organizer");
  const rows = await env.DB.prepare("SELECT personalization, message_body FROM message_submissions WHERE campaign_id IS NULL").all();
  expect(rows.results).toHaveLength(2);
  for (const row of rows.results) {
    expect(row.personalization).toBeNull();
    expect(row.message_body).toContain("[MEMBER]");
  }
});

it("does not set a guest cookie for embedded sends", async () => {
  const html = await send("campaign-without-step", false, true);
  expect(html).not.toContain("Save this message to your account");
});

it("leaves the guest cookie alone when every office fails on write", async () => {
  deliveryStatus = "error";
  const html = await send("", false);
  expect(html).toContain("Save time next time");
});

/** Presses Send on /write and opens the receipt in the same browser. */
async function press(browser: string, message: string, to = ["Z000001", "Z000002"], slug = "campaign-with-step") {
  const body = new FormData();
  const values = { a: address, c: slug, firstName: "First", lastName: "Last", email, mode: "own", subject, message, copy: "on" };
  for (const [key, value] of Object.entries(values)) body.set(key, value);
  for (const id of to) body.append("to", id);
  const request = new Request("https://democracy.io/write", { method: "POST", body, headers: { cookie: browser } });
  const response = await write({ request } as never).catch((e) => e);
  expect(response.status).toBe(302);
  const receipt = new URL(response.headers.get("Location"), request.url);
  const set = response.headers.get("Set-Cookie")?.split(";")[0];
  const jar = [...browser.split("; ").filter((c) => !set || c.split("=")[0] !== set.split("=")[0]), set].filter(Boolean).join("; ");
  const open = async () => {
    const data = await sentLoader({ request: new Request(receipt, { headers: { cookie: jar } }) } as never);
    return { data, html: render(<Sent {...({ loaderData: data } as ComponentProps<typeof Sent>)} />) };
  };
  return { jar, open };
}
const ownersOf = async (message: string) =>
  (await env.DB.prepare("SELECT user_id FROM message_submissions WHERE instr(message_body, ?)").bind(message).all<{ user_id: string | null }>()).results.map((r) => r.user_id);

it("offers to add a guest's letter to the account when it's sent again signed in, but never adds it unasked", async () => {
  const message = "Please keep our neighborhood library open late.";
  await press("", message);
  expect(fills).toBe(2);
  // The first receipt never arrived. They sign in and send it again.
  const { jar, open } = await press(cookie, message);
  expect(fills).toBe(2);
  expect(await ownersOf(message)).toEqual([null, null]);
  const { data, html } = await open();
  expect(html).toContain("Delivered");
  expect(html).toContain(`Add it to the history for ${email}.`);
  const { id, ref } = data.saveAccount!;
  await env.DB.prepare("UPDATE profiles SET visibility = 'private' WHERE user_id = ?").bind(id).run();
  const save = new Request("https://democracy.io/account", { method: "POST", headers: { cookie: jar }, body: new URLSearchParams({ intent: "save-guest", ref, account: id }) });
  await accountAction({ request: save } as never).catch((e) => e);
  expect(await ownersOf(message)).toEqual([id, id]);
  // Their own letter, sent a third time, has nothing left to add.
  expect((await (await press(cookie, message)).open()).data.saveAccount).toBeNull();
  expect(fills).toBe(2);
});

/** A signed-in browser for a new account. */
async function account(address: string) {
  const session = (await consumeSignInToken(env.DB, await createSignInToken(env.DB, address, null)))!;
  await env.DB.prepare("UPDATE profiles SET visibility = 'private' WHERE user_id = ?").bind(session.user.id).run();
  return { id: session.user.id, cookie: (await sessionCookie.serialize(session.sessionToken)).split(";")[0] };
}
const saveGuest = (jar: string, id: string, ref: string) => accountAction({
  request: new Request("https://democracy.io/account", { method: "POST", headers: { cookie: jar }, body: new URLSearchParams({ intent: "save-guest", ref, account: id }) }),
} as never).catch((e) => e);
const guestRefs = async (jar: string) => {
  const cookie = jar.split("; ").filter((c) => c.startsWith("__Host-dio_guest_sent=")).at(-1)!;
  return (await verifyValue<{ sends: { ref: string }[] }>(env.SESSION_SECRET!, await guest.parse(cookie)))!.sends.map((s) => s.ref);
};

it("doesn't let another account take a guest's letter by sending the same one", async () => {
  const message = "Please keep the ferry running on weekends.";
  await press("", message);
  const other = await account("other@example.test");
  const { jar, open } = await press(other.cookie, message);
  expect(fills).toBe(2);
  const { data, html } = await open();
  expect(data.saveAccount).toBeNull();
  expect(html).not.toContain("Add this message");
  const [ref] = await guestRefs(jar);
  expect((await saveGuest(jar, other.id, ref)).headers.get("Location")).toBe("/account?saved=0");
  expect(await ownersOf(message)).toEqual([null, null]);
});

it("saves only the offices on the receipt, even if an earlier one covered more", async () => {
  const message = "Please plant more trees on Main Street.";
  const first = await press("", message);
  const second = await press(first.jar, message, ["Z000001"]);
  expect(fills).toBe(2);
  const { data, html } = await second.open();
  expect(html).toContain("Use the email address you put on the message.");
  const [older, newer] = await guestRefs(second.jar);
  expect(data.saveHref).toContain(newer);
  expect(data.saveHref).not.toContain(older);
});

it.each([true, false])("doesn't call a letter sent, or send the person on, while the first attempt may still be running (signed in: %s)", async (signedIn) => {
  const message = "Please repair the bridge on our street. " + signedIn;
  await press("", message);
  const lost = (await env.DB.prepare("SELECT * FROM message_submissions WHERE instr(message_body, ?) AND bioguide_id = 'Z000002'").bind(message).first<Record<string, string>>())!;
  await env.DB.prepare("DELETE FROM message_submissions WHERE id = ?").bind(lost.id).run();
  outbox.messages = [];
  // Skip the wait for the first attempt instead of sitting through it.
  let skipped = 0;
  const real = Date.now;
  const clock = vi.spyOn(Date, "now").mockImplementation(() => real() + skipped);
  const timer = globalThis.setTimeout;
  const firstPoll = vi.spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void, ms?: number, ...rest: unknown[]) => {
    if (ms === 500) skipped = 96_000;
    return timer(run, ms, ...rest);
  }) as typeof setTimeout);
  try {
    const { open } = await press(signedIn ? cookie : "", message);
    expect(fills).toBe(2);
    const before = await open();
    expect(before.html).toContain("Reload this page in a few minutes to check.");
    expect(before.html).toContain("you can send it again an hour after you first sent it.");
    for (const text of ["Learn more", "Save time next time", "to your account"]) expect(before.html).not.toContain(text);
    const copy = outbox.messages![0].text;
    expect(copy).toContain("Sen. A B — Your message may have gone through, but we couldn't confirm it when we sent this email.");
    expect(copy).not.toContain("We won't try again");

    // Too late for that attempt to still be running: say so, and let the person get on with the rest.
    skipped = 221_000;
    const over = await open();
    expect(over.html).toContain("Your message may have gone through, but we couldn&#x27;t confirm it.");
    expect(over.html).not.toContain("Reload this page");
    expect(over.html).toContain("Learn more");

    // Or it lands after all.
    skipped = 100_000;
    const columns = Object.keys(lost);
    await env.DB.prepare(`INSERT INTO message_submissions (${columns}) VALUES (${columns.map(() => "?")})`).bind(...Object.values(lost)).run();
    const after = await open();
    expect(after.html).not.toContain("may have gone through");
    expect(after.html).toContain("Learn more");
    expect(signedIn ? after.data.saveAccount : after.data.saveHref).not.toBeNull();
    if (!signedIn) {
      const link = new URL(copy.match(/https:\/\/[^\s]+/)![0]);
      const data = await copyLoader({ request: new Request(link) } as never);
      expect(render(<Copy {...({ loaderData: data } as ComponentProps<typeof Copy>)} />)).toContain("Sen. A B");
    }
  } finally {
    firstPoll.mockRestore();
    clock.mockRestore();
  }
});

it("explains a copy link whose letter has no record", async () => {
  const token = await signValue(env.SESSION_SECRET!, { kind: "copy", ids: [crypto.randomUUID()] });
  const data = await copyLoader({ request: new Request(`https://democracy.io/copy?t=${encodeURIComponent(token)}`) } as never);
  const page = render(<Copy {...({ loaderData: data } as ComponentProps<typeof Copy>)} />);
  expect(page).toContain("If you sent it in the last few minutes, reload this page shortly.");
  expect(page).not.toContain("expired");
});

async function pendingRequest(browser: string, office = "Z000001") {
  const { token } = await createPendingSend(env.DB, {
    address: { state: "IL", district: "4", address: "test", components: { cityName: "City", stateAbbreviation: "IL" } },
    bioguideIds: [office], subject, message: letter, campaignSlug: null, client: null,
    sender: { firstName: "A", lastName: "B", email: [crypto.randomUUID(), "example.test"].join("@") },
  });
  const request = new Request("https://democracy.io/confirm", {
    method: "POST", body: new URLSearchParams({ t: token, intent: "send", to: office }),
    headers: { cookie: browser },
  });
  return { token, request };
}

async function confirmGuest(browser: string, office = "Z000001") {
  const { request } = await pendingRequest(browser, office);
  const response = await confirm({ request } as never).catch((e) => e);
  expect(response.status).toBe(302);
  return { response, request };
}

it.each(["INSERT ON message_submissions", "UPDATE OF payload ON pending_sends"])(
  "shows the receipt and keeps the link used after a failed %s", async (operation) => {
    const { token, request } = await pendingRequest("");
    await env.DB.prepare(`CREATE TRIGGER reject_write BEFORE ${operation} BEGIN SELECT RAISE(ABORT, 'write failed'); END`).run();
    try {
      const response = await confirm({ request: request.clone() } as never).catch((e) => e);
      expect(fills).toBe(1);
      expect(response.status).toBe(302);
      const receipt = new URL(response.headers.get("Location"), request.url);
      expect(receipt.pathname).toBe("/sent");
      const data = await sentLoader({ request: new Request(receipt) } as never);
      expect(data.result.outcomes).toMatchObject([{ bioguideId: "Z000001", status: "success" }]);
      expect((await readPendingSend(env.DB, token)).status).toBe("used");
      expect(await confirm({ request } as never)).toMatchObject({ init: { status: 410 } });
      expect(fills).toBe(1);
    } finally {
      await env.DB.prepare("DROP TRIGGER reject_write").run();
    }
  },
);

it("releases the link if the account lookup fails before sending", async () => {
  const { token, request } = await pendingRequest(cookie);
  await env.DB.prepare("ALTER TABLE sessions RENAME TO unavailable_sessions").run();
  try {
    const response = await confirm({ request: request.clone() } as never);
    expect(response).toMatchObject({ init: { status: 500 }, data: { errors: [expect.stringContaining("Nothing went out")] } });
    expect(fills).toBe(0);
    expect((await readPendingSend(env.DB, token)).status).toBe("ready");
  } finally {
    await env.DB.prepare("ALTER TABLE unavailable_sessions RENAME TO sessions").run();
  }
  await expect(confirm({ request } as never)).rejects.toMatchObject({ status: 302 });
  expect(fills).toBe(1);
});

it("does not send if the receipt signing key is missing", async () => {
  const { token, request } = await pendingRequest("");
  const secret = env.SESSION_SECRET;
  try {
    delete env.SESSION_SECRET;
    expect(await confirm({ request } as never)).toMatchObject({ init: { status: 500 } });
    expect(fills).toBe(0);
    expect((await readPendingSend(env.DB, token)).status).toBe("ready");
  } finally {
    env.SESSION_SECRET = secret;
  }
});

it("shows the receipt when saving contact details fails after delivery", async () => {
  await env.DB.prepare("CREATE TRIGGER reject_details BEFORE INSERT ON saved_details BEGIN SELECT RAISE(ABORT, 'write failed'); END").run();
  try {
    const body = new URLSearchParams({ a: address, firstName: "First", lastName: "Last", email, subject, message: letter, to: "Z000001", saveDetails: "on" });
    const request = new Request("https://democracy.io/write", { method: "POST", body, headers: { cookie } });
    const response = await write({ request } as never).catch((e) => e);
    expect(fills).toBe(1);
    expect(response.status).toBe(302);
    const receipt = new URL(response.headers.get("Location"), request.url);
    const data = await sentLoader({ request: new Request(receipt) } as never);
    expect(data.result.outcomes).toMatchObject([{ bioguideId: "Z000001", status: "success" }]);
  } finally {
    await env.DB.prepare("DROP TRIGGER reject_details").run();
  }
});

it("leaves the guest cookie alone when every office fails on confirmation", async () => {
  deliveryStatus = "error";
  const { response } = await confirmGuest("");
  expect(response.headers.get("Set-Cookie")).toBeNull();
});

it("evicts the oldest whole send on confirmation, but never offers it to a different signed-in account", async () => {
  const sends = Array.from({ length: 10 }, () => ({
    ref: crypto.randomUUID().replaceAll("-", ""),
    ids: Array.from({ length: 3 }, () => crypto.randomUUID()),
    exp: Math.floor(Date.now() / 1000) + 3600,
  }));
  const prior = await guest.serialize(await signValue(env.SESSION_SECRET!, { kind: "guest-sent", sends }));
  for (const signedIn of [false, true]) {
    const { response, request } = await confirmGuest(signedIn ? cookie : prior.split(";")[0]);
    const receipt = new URL(response.headers.get("Location"), request.url);
    const data = await sentLoader({ request: new Request(receipt) } as never);
    const id = data.result.outcomes[0].id;
    expect(await env.DB.prepare("SELECT user_id FROM message_submissions WHERE id = ?").bind(id).first()).toEqual({ user_id: null });
    const header = response.headers.get("Set-Cookie");
    if (signedIn) {
      expect(header).toBeNull();
    } else {
      expect(header.length).toBeLessThan(4096);
      const value = await guest.parse(header);
      expect(await verifyValue(env.SESSION_SECRET!, value)).toEqual({
        kind: "guest-sent",
        sends: [...sends.slice(1), { ref: expect.stringMatching(/^[a-f0-9]{32}$/), ids: [id], exp: expect.any(Number) }],
      });
      expect(await verifyValue(env.SESSION_SECRET!, value, Date.now() + 23_400_000)).not.toBeNull();
      expect(await verifyValue(env.SESSION_SECRET!, value, Date.now() + 25_201_000)).toBeNull();
    }
  }
});

it("keeps a campaign next step hidden until the last CAPTCHA is done", async () => {
  const token = await signValue(env.SESSION_SECRET!, {
    campaign: { slug: "campaign-with-step", title: "Campaign with step" },
    outcomes: [
      { id: "done", name: "A", bioguideId: "Z000001", status: "success" },
      { id: "waiting", name: "B", bioguideId: "Z000002", status: "captcha_needed" },
    ],
  });
  const request = new Request(`https://democracy.io/sent?r=${token}`);
  const data = await sentLoader({ request } as never);
  const html = render(<Sent {...({ loaderData: data } as ComponentProps<typeof Sent>)} />);
  expect(html).toContain("Needs one more step");
  expect(html).not.toContain("https://example.org/more");
});

it("asks for review after an in-place template change instead of misclassifying the original letter", async () => {
  const slug = "revised-campaign";
  const request = new Request(`https://democracy.io/write?a=${address}&c=${slug}`);
  const data = await writeLoader({ request } as never);
  const body = new FormData();
  body.set("a", address);
  body.set("c", slug);
  body.set("v", data.campaign!.versionId);
  body.set("templateHash", data.campaign!.templateHash);
  await env.DB.prepare("UPDATE campaign_letter_versions SET letter_text = 'Revised letter' WHERE id = ?").bind(data.campaign!.versionId).run();
  const result = await write({ request: new Request(request, { method: "POST", body }) } as never);
  expect(result.init?.status).toBe(409);
  expect(result.data.errors[0]).toContain("organizer just updated");
});

it("shows field insertion buttons and two office-specific previews on the campaign form", () => {
  const html = render(<CampaignForm mode="create" issues={[]} values={{ ...EMPTY_CAMPAIGN, letter, subject }} busy={false} />);
  expect(html).toContain("[FULL_NAME]</button>");
  expect(html).toContain("Action for Illinois from Senator Example");
  expect(html).toContain("Please support schools across California in the U.S. House of Representatives, Representative Sample.");
  expect(html).toContain('name="nextStepUrl"');
  expect(html).toContain('name="nextStepLabel"');
});

it.each([false, true])("explains the handoff on the receipt and requested copy (signed in %s)", async (signedIn) => {
  const html = await send("campaign-with-step", signedIn, false, ["B001243"]);
  expect(html).toContain("Your message is on its way");
  expect(html).not.toMatch(/>Delivered<|keep trying|form fix|go through/i);
  expect(outbox.messages).toHaveLength(1);
  const copy = outbox.messages![0];
  expect(html).toContain(">On its way via Action Network</span>");
  const views = [html, copy.text, copy.html];
  if (signedIn) {
    const id = await env.DB.prepare("SELECT user_id FROM message_submissions WHERE bioguide_id = 'B001243' AND user_id IS NOT NULL").first<string>("user_id");
    const history = await messageHistory(env.DB, id!);
    expect(history.results.find((r) => r.recipients.includes("Sen. A D"))!.recipients).toBe("Sen. A D (On its way via Action Network)");
  } else {
    expect(html).toContain("Save this message to your account");
    for (const body of [copy.text, copy.html]) expect(body).toMatch(/You asked for a copy[\s\S]*Action Network/);
    const url = new URL(copy.text.match(/https:\/\/[^\s]+/)![0]);
    const data = await copyLoader({ request: new Request(url) } as never);
    views.push(render(<Copy {...({ loaderData: data } as ComponentProps<typeof Copy>)} />));
  }
  for (const view of views) {
    expect(view).toContain("Action Network");
    expect(view).toContain("usually within about 6 hours");
    expect(view).toContain("We’ll check for a confirmation and email you if your message doesn’t seem to have arrived");
  }
});

it("keeps reCAPTCHA handoffs on the way for embeds and assistant confirmations", async () => {
  expect(await send("campaign-with-step", false, true, ["B001243"])).toContain("Action Network");
  const { response, request } = await confirmGuest("", "B001243");
  const receipt = new URL(response.headers.get("Location"), request.url);
  const data = await sentLoader({ request: new Request(receipt) } as never);
  expect(data.result.outcomes[0].status).toBe("queued_an");
});

it("doesn't claim nothing was sent when a second tab cancels after sending", async () => {
  const { token, request } = await pendingRequest("");
  await confirm({ request } as never).catch((e) => e);
  expect(fills).toBe(1);
  const cancel = () => confirm({ request: new Request("https://democracy.io/confirm", {
    method: "POST", body: new URLSearchParams({ t: token, intent: "cancel" }),
  }) } as never);
  expect(await cancel()).toMatchObject({ init: { status: 409 }, data: { errors: [expect.stringContaining("may have been sent")] } });
});

it("says the link may be used up when it can't be reopened", async () => {
  const { request } = await pendingRequest(cookie);
  await env.DB.prepare("ALTER TABLE sessions RENAME TO unavailable_sessions").run();
  await env.DB.prepare("CREATE TRIGGER reject_release BEFORE UPDATE ON pending_sends WHEN NEW.confirmed_at IS NULL BEGIN SELECT RAISE(ABORT, 'write failed'); END").run();
  try {
    const response = await confirm({ request } as never);
    expect(response).toMatchObject({ init: { status: 500 }, data: { errors: [expect.stringContaining("may not work again")] } });
    expect(fills).toBe(0);
  } finally {
    await env.DB.prepare("DROP TRIGGER reject_release").run();
    await env.DB.prepare("ALTER TABLE unavailable_sessions RENAME TO sessions").run();
  }
});

it("offers a guest no copy or saving for a delivered letter we couldn't record", async () => {
  await env.DB.prepare("CREATE TRIGGER reject_write BEFORE INSERT ON message_submissions BEGIN SELECT RAISE(ABORT, 'write failed'); END").run();
  try {
    const body = new URLSearchParams({ a: address, firstName: "First", lastName: "Last", email, subject, message: letter, to: "Z000001", copy: "on" });
    const request = new Request("https://democracy.io/write", { method: "POST", body });
    const response = await write({ request } as never).catch((e) => e);
    expect(fills).toBe(1);
    expect(outbox.messages).toEqual([]);
    const receipt = new URL(response.headers.get("Location"), request.url);
    const browser = response.headers.get("Set-Cookie")?.split(";")[0] ?? "";
    const data = await sentLoader({ request: new Request(receipt, { headers: { cookie: browser } }) } as never);
    expect(data.result.outcomes).toMatchObject([{ status: "success" }]);
    expect(data.saveHref).toBeNull();
  } finally {
    await env.DB.prepare("DROP TRIGGER reject_write").run();
  }
});
