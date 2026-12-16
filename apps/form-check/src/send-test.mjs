#!/usr/bin/env node
// Sends one real TEST message through an office's web form by running its
// contact-congress YAML the way Phantom does, including the final click_on.
// Use it to prove a YAML fix delivers before opening a contact-congress PR.
//
//   node src/send-test.mjs --file ../contact-congress/members/G000386.yaml --identity identity.json          # dry run: fills, stops before submit
//   node src/send-test.mjs --file ../contact-congress/members/G000386.yaml --identity identity.json --send   # really submits
//
// identity.json: { prefix, first, last, email, phone, street, street2, city, state, zip5, zip4, county, subject, message, topic }
// Use a USPS post office in the senator's state (or the representative's district) as the address,
// and a subject that starts with "TEST" (the tool refuses anything else). Options: --topic VALUE --artifacts DIR --headed
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { chromium } from "playwright";
import { BIOGUIDE, SUBMITS, allowedUrl, expectedOptions, isStub, looksBlocked, parseMember } from "./steps.mjs";

const STATES = {
  AL: "Alabama", AK: "Alaska", AZ: "Arizona", AR: "Arkansas", CA: "California", CO: "Colorado", CT: "Connecticut", DE: "Delaware",
  DC: "District of Columbia", FL: "Florida", GA: "Georgia", HI: "Hawaii", ID: "Idaho", IL: "Illinois", IN: "Indiana", IA: "Iowa",
  KS: "Kansas", KY: "Kentucky", LA: "Louisiana", ME: "Maine", MD: "Maryland", MA: "Massachusetts", MI: "Michigan", MN: "Minnesota",
  MS: "Mississippi", MO: "Missouri", MT: "Montana", NE: "Nebraska", NV: "Nevada", NH: "New Hampshire", NJ: "New Jersey",
  NM: "New Mexico", NY: "New York", NC: "North Carolina", ND: "North Dakota", OH: "Ohio", OK: "Oklahoma", OR: "Oregon",
  PA: "Pennsylvania", RI: "Rhode Island", SC: "South Carolina", SD: "South Dakota", TN: "Tennessee", TX: "Texas", UT: "Utah",
  VT: "Vermont", VA: "Virginia", WA: "Washington", WV: "West Virginia", WI: "Wisconsin", WY: "Wyoming", PR: "Puerto Rico",
};

const CAPTCHA = 'iframe[src*="recaptcha"], iframe[src*="hcaptcha"], iframe[src*="turnstile"], .g-recaptcha, .h-captcha, .cf-turnstile, img[src*="captcha" i]';

/** The $VARIABLE values Phantom would get for this sender. */
export function variablesFor(id) {
  const digits = String(id.phone ?? "").replace(/\D/g, "").replace(/^1(?=\d{10}$)/, "");
  const phone = digits.length === 10 ? `${digits.slice(0, 3)}-${digits.slice(3, 6)}-${digits.slice(6)}` : "";
  return {
    $NAME_PREFIX: id.prefix ?? "",
    $NAME_FIRST: id.first,
    $NAME_LAST: id.last,
    $NAME_FULL: `${id.first} ${id.last}`,
    $ADDRESS_STREET: id.street,
    $ADDRESS_STREET_2: id.street2 ?? "",
    $ADDRESS_CITY: id.city,
    $ADDRESS_STATE_POSTAL_ABBREV: id.state,
    $ADDRESS_STATE_FULL: STATES[id.state] ?? id.state,
    $ADDRESS_COUNTY: id.county ?? "",
    $ADDRESS_ZIP5: id.zip5,
    $ADDRESS_ZIP4: id.zip4 ?? "",
    $ADDRESS_ZIP_PLUS_4: id.zip4 ? `${id.zip5}-${id.zip4}` : id.zip5,
    $PHONE: phone,
    $PHONE_PARENTHESES: phone ? `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}` : "",
    $EMAIL: id.email,
    $SUBJECT: id.subject,
    $MESSAGE: id.message,
    $TOPIC: id.topic ?? "",
  };
}

/** Refuses anything that isn't plainly a test message. */
export function checkIdentity(id) {
  const errors = [];
  for (const k of ["first", "last", "email", "street", "city", "state", "zip5", "subject", "message"]) if (!id?.[k]) errors.push(`identity.${k} is missing`);
  if (id?.subject && !/^\s*test\b/i.test(id.subject)) errors.push('The subject must start with "TEST" so the office knows to ignore it.');
  if (id?.state && !STATES[id.state]) errors.push(`Unknown state ${id.state}`);
  return errors;
}

/** The value Phantom would put in this field: a $VARIABLE from the sender, or the YAML's own constant. */
export function valueFor(item, vars) {
  const v = item.value;
  if (typeof v === "string" && v.startsWith("$")) return vars[v] ?? "";
  return v == null ? "" : String(v);
}

/** For a select, accept either an option value or its label from the YAML's option map. */
export function optionValue(item, wanted) {
  const opts = expectedOptions(item);
  if (!opts) return wanted;
  const hit = opts.find((o) => o.value === wanted) ?? opts.find((o) => o.label === wanted) ?? opts.find((o) => o.label.toLowerCase() === String(wanted).toLowerCase());
  return hit ? hit.value : wanted;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function frameFor(page, item) {
  if (!item?.within_frame) return page.mainFrame();
  const handle = await page.waitForSelector(item.within_frame, { timeout: 10_000 }).catch(() => null);
  return (await handle?.contentFrame()) ?? null;
}

/**
 * @param {import('playwright').Browser} browser
 * @param {ReturnType<typeof parseMember>} member
 * @param {Record<string,string>} vars
 */
export async function sendTest(browser, member, vars, { send = false, artifactsDir, allowHosts = [], timeoutMs = 10_000 } = {}) {
  const notes = [];
  const result = (status, extra = {}) => ({ bioguide: member.bioguide, status, sent: send && submitted, notes, ...extra, at: new Date().toISOString() });
  let submitted = false;
  let submitButton = null;
  if (isStub(member)) return result("skipped", { notes: ["This office takes messages through CWC, not a web form."] });

  const context = await browser.newContext({
    userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36",
    viewport: { width: 1280, height: 1600 },
  });
  // A dry run must never write anything to the office: answer every non-GET
  // request locally, in case a javascript step or the page submits in a way
  // the SUBMITS check below doesn't recognise.
  let blockedWrites = 0;
  if (!send) {
    await context.routeWebSocket(/.*/, (ws) => ws.close());
    await context.route("**/*", (route) => {
      const m = route.request().method();
      if (m === "GET" || m === "HEAD") return route.continue();
      blockedWrites++;
      return route.fulfill({ status: 204, body: "" });
    });
  }
  const page = await context.newPage();
  page.setDefaultTimeout(timeoutMs);
  let lastStatus = null;
  page.on("response", (res) => {
    if (res.request().isNavigationRequest() && res.frame() === page.mainFrame()) lastStatus = res.status();
  });
  // Submits made through fetch/XHR (some forms post with JavaScript) count too.
  page.on("response", (res) => {
    const m = res.request().method();
    if (submitted && m !== "GET" && m !== "HEAD" && res.request().resourceType() !== "document") lastStatus = res.status();
  });
  const shot = async (name) => {
    if (!artifactsDir || !BIOGUIDE.test(member.bioguide)) return;
    const dir = join(artifactsDir, member.bioguide);
    await mkdir(dir, { recursive: true });
    await page.screenshot({ path: join(dir, name), fullPage: true, type: "jpeg", quality: 60 }).catch(() => undefined);
  };

  try {
    for (const step of member.steps) {
      switch (step.kind) {
        case "visit": {
          if (!allowedUrl(step.url, allowHosts)) return result("error", { notes: [`Won't visit ${step.url}: only https senate.gov/house.gov pages.`] });
          const res = await page.goto(step.url, { waitUntil: "domcontentloaded", timeout: 45_000 });
          await page.waitForLoadState("load", { timeout: 10_000 }).catch(() => undefined);
          if (looksBlocked(res?.status() ?? 0, await page.title().catch(() => ""))) return result("blocked", { notes: ["The site showed a bot wall."] });
          break;
        }
        case "wait":
          await sleep(Math.min(Number(step.items[0]?.value ?? 1) || 1, 15) * 1000);
          break;
        case "javascript": {
          // Some YAMLs submit with a javascript click instead of click_on: treat that step as the submit.
          const submits = step.items.some((item) => SUBMITS.test(String(item.value ?? "")));
          if (submits && !submitted) {
            if (await page.locator(CAPTCHA).count()) {
              await shot("filled.jpg");
              return result("captcha", { notes: ["The form shows a CAPTCHA before submitting; a person has to solve it."] });
            }
            await shot("filled.jpg");
            if (!send) {
              notes.push(`Dry run: stopped before step ${step.index} (a javascript step that clicks or submits) without running it.`);
              return result("dry_run_ok");
            }
            submitted = true;
          }
          for (const item of step.items) await (await frameFor(page, item))?.evaluate(String(item.value));
          if (submits) {
            await page.waitForLoadState("load", { timeout: 20_000 }).catch(() => undefined);
            await page.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => undefined);
          }
          break;
        }
        case "find":
          for (const item of step.items) {
            const frame = await frameFor(page, item);
            const wait = Math.min(Number(item.options?.wait) || 15, 30) * 1000;
            let loc = frame.locator(item.selector);
            if (item.value) loc = loc.filter({ hasText: String(item.value) });
            const ok = await loc.first().waitFor({ state: "visible", timeout: wait }).then(() => true, () => false);
            if (!ok) {
              await shot(submitted ? "after-submit.jpg" : "failed.jpg");
              if (submitted && (await page.locator(CAPTCHA).count())) return result("captcha", { notes: ["The form asked for a CAPTCHA after submitting."] });
              return result(submitted ? "not_confirmed" : "error", { notes: [`find ${item.selector}${item.value ? ` "${item.value}"` : ""}: never appeared${submitted ? " after submitting" : ""}.`] });
            }
          }
          break;
        case "fill_in":
        case "select":
        case "check":
        case "uncheck":
        case "choose":
          for (const item of step.items) {
            if (!item.selector) continue;
            const frame = await frameFor(page, item);
            const loc = frame.locator(item.selector).first();
            const v = valueFor(item, vars);
            try {
              if (step.kind === "fill_in") {
                if (!v && !item.required) continue;
                const max = Number(item.options?.max_length);
                await loc.fill(max > 0 ? v.slice(0, max) : v);
              } else if (step.kind === "select") {
                if (!v) continue;
                const want = optionValue(item, v);
                await loc.selectOption(want, { timeout: 3_000 }).catch(() => loc.selectOption({ label: want }, { timeout: 3_000 }));
              } else if (step.kind === "uncheck") {
                await loc.uncheck({ force: true });
              } else {
                await loc.check({ force: true });
              }
            } catch (e) {
              await shot("failed.jpg");
              return result("error", { notes: [`${step.kind} ${item.value ?? ""} (${item.selector}): ${e.message.split("\n")[0]}`] });
            }
          }
          break;
        case "recaptcha":
          await shot("filled.jpg");
          return result("captcha", { notes: ["The YAML has a reCAPTCHA step; a person has to solve it."] });
        case "click_on": {
          const item = step.items[0] ?? {};
          if (!submitted && (await page.locator(CAPTCHA).count())) {
            await shot("filled.jpg");
            return result("captcha", { notes: ["The form shows a CAPTCHA before submitting; a person has to solve it."] });
          }
          await shot(submitted ? `before-click-${step.index}.jpg` : "filled.jpg");
          if (!send) {
            notes.push(`Dry run: stopped before step ${step.index} (click_on) without submitting.`);
            return result("dry_run_ok");
          }
          const frame = await frameFor(page, item);
          const loc = frame.locator(item.selector).first();
          const want = member.success?.body?.contains;
          if (want && !submitButton) {
            // Some pages show the success text before submitting (e.g. in the intro), so remember the button too.
            const before = await page.locator("body").innerText().catch(() => "");
            if (before.toLowerCase().includes(String(want).toLowerCase())) submitButton = loc;
          }
          submitted = true;
          await Promise.all([page.waitForLoadState("load", { timeout: 20_000 }).catch(() => undefined), loc.click({ timeout: timeoutMs })]);
          await page.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => undefined);
          break;
        }
        default:
          notes.push(`Skipped unknown step "${step.kind}".`);
      }
    }
    await shot("after-submit.jpg");
    if (blockedWrites) notes.push(`Blocked ${blockedWrites} request(s) that would have written to the site during the dry run.`);
    if (!submitted) return result(send ? "error" : "dry_run_ok", { notes: [...notes, "The YAML has no click_on step."] });
    const want = member.success?.body?.contains;
    const body = await page.locator("body").innerText().catch(() => "");
    let found = want ? body.toLowerCase().includes(String(want).toLowerCase()) : null;
    if (found && submitButton && (await submitButton.isVisible().catch(() => false))) {
      found = false;
      notes.push("The success text was already on the page before submitting and the submit button is still there, so delivery isn't confirmed: check after-submit.jpg.");
    }
    if (await page.locator(CAPTCHA).count()) notes.push("A CAPTCHA is on the page after submitting.");
    const status = want ? (found ? "delivered" : "not_confirmed") : "submitted";
    notes.push(want ? `Success text "${want}" ${found ? "found" : "not found"} on the page after submitting (HTTP ${lastStatus ?? "?"}).` : "The YAML has no success text to check.");
    return result(status, { httpStatus: lastStatus });
  } catch (e) {
    await shot("failed.jpg");
    return result("error", { notes: [...notes, e.message.split("\n")[0]] });
  } finally {
    await context.close().catch(() => undefined);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { values } = parseArgs({
    options: {
      file: { type: "string" },
      identity: { type: "string" },
      topic: { type: "string" },
      send: { type: "boolean", default: false },
      artifacts: { type: "string", default: "send-test-artifacts" },
      headed: { type: "boolean", default: false },
    },
  });
  if (!values.file || !values.identity) {
    console.error("Usage: send-test.mjs --file members/X.yaml --identity identity.json [--topic VALUE] [--send]");
    process.exit(2);
  }
  const member = parseMember(await readFile(values.file, "utf8"));
  const id = JSON.parse(await readFile(values.identity, "utf8"));
  if (values.topic) id.topic = values.topic;
  const errors = checkIdentity(id);
  if (errors.length) {
    console.error(errors.join("\n"));
    process.exit(2);
  }
  const browser = await chromium.launch({ headless: !values.headed, executablePath: process.env.FORM_CHECK_CHROMIUM || undefined, chromiumSandbox: process.env.FORM_CHECK_SANDBOX !== "0" });
  const r = await sendTest(browser, member, variablesFor(id), { send: values.send, artifactsDir: values.artifacts });
  await browser.close();
  // No names, addresses or message text in the output.
  console.log(JSON.stringify(r, null, 2));
  await writeFile(join(values.artifacts, `${member.bioguide}.json`), JSON.stringify(r, null, 2)).catch(() => undefined);
  process.exit(["delivered", "dry_run_ok", "submitted"].includes(r.status) ? 0 : 1);
}
