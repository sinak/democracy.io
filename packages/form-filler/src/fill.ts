import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { Browser, BrowserContext, Locator, Request, Response } from "playwright";
import { BIOGUIDE, SUBMITS, allowedUrl, expectedOptions, isStub, looksBlocked, option, submitCount, type Item, type Member, type Step } from "./steps.ts";

const CAPTCHA = 'iframe[src*="recaptcha"], iframe[src*="hcaptcha"], iframe[src*="turnstile"], .g-recaptcha, .h-captcha, .cf-turnstile, img[src*="captcha" i]';

/** The value Phantom would put in this field: a $VARIABLE from the sender, or the YAML's own constant. */
export function valueFor(item: Item, vars: Record<string, string>) {
  const v = item.value;
  if (typeof v === "string" && v.startsWith("$")) return vars[v] ?? "";
  return v == null ? "" : String(v);
}

/** For a select, accept either an option value or its label from the YAML's option map. */
export function optionValue(item: Item, wanted: string) {
  const opts = expectedOptions(item);
  if (!opts) return wanted;
  const hit = opts.find((o) => o.value === wanted) ?? opts.find((o) => o.label === wanted) ?? opts.find((o) => o.label.toLowerCase() === String(wanted).toLowerCase());
  return hit ? hit.value : wanted;
}

export type Outcome = "success" | "not_submitted" | "unconfirmed" | "captcha_required" | "bot_wall" | "over_limit";

export interface FillOptions {
  send?: boolean;
  strict?: boolean;
  artifactsDir?: string;
  allowHosts?: string[];
  timeoutMs?: number;
  signal?: AbortSignal;
  deadline?: () => number;
  beforeSubmit?: (canSubmit?: () => boolean) => Promise<void>;
  onStep?: (step: Step) => void;
}

function firstLine(error: unknown) {
  return error instanceof Error ? error.message.split("\n")[0] : "Form failed.";
}

function navigationFrame(event: Request | Response) {
  try {
    return event.frame();
  } catch {
    // A navigation can start before Playwright knows its frame.
    return null;
  }
}

export async function fillForm(browser: Browser, member: Member, vars: Record<string, string>, options: FillOptions = {}) {
  const { send = false, strict = false, artifactsDir, allowHosts = [], timeoutMs = 10_000, signal } = options;
  const notes: string[] = [];
  let submitted = false;
  let blocked = false;
  let offSite = false;
  let earlyPost = false;
  let requestFailed = false;
  let lastStatus: number | null = null;
  let context: BrowserContext | undefined;
  const close = () => context?.close().catch(() => undefined);
  const allowed = (url: string) => allowedUrl(url, allowHosts, strict);
  const timeout = (limit = timeoutMs) => {
    signal?.throwIfAborted();
    if (offSite || blocked || earlyPost) throw new Error("Navigation stopped.");
    const ms = Math.min(limit, (options.deadline?.() ?? Infinity) - Date.now());
    if (ms <= 0) throw new Error("Time limit reached.");
    return ms;
  };
  // Only the CLI uses the detailed report. The sender consumes the outcome alone.
  function result(status: string, extra: { notes?: string[]; httpStatus?: number | null } = {}, field?: string) {
    const outcome: Outcome = submitted
      ? status === "delivered" && !offSite && !requestFailed ? "success" : "unconfirmed"
      : earlyPost ? "not_submitted"
      : blocked || status === "blocked" ? "bot_wall"
      : status === "captcha" ? "captcha_required"
      : field ? "over_limit" : "not_submitted";
    return {
      outcome, field,
      report: { bioguide: member.bioguide, status, sent: send && submitted, notes, ...extra, at: new Date().toISOString() },
    };
  }
  if (strict && submitCount(member) > 1) return result("error");
  if (isStub(member)) return result("skipped", { notes: ["This office takes messages through CWC, not a web form."] });

  let shot = async (_name: string) => {};
  try {
    timeout();
    context = await browser.newContext({
      userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36",
      viewport: { width: 1280, height: 1600 },
      serviceWorkers: strict ? "block" : "allow",
    });
    signal?.addEventListener("abort", close, { once: true });
    timeout();
    const page = await context.newPage();
    page.setDefaultTimeout(timeout());
    function checkWall(status: number, title: string) {
      if (!submitted && looksBlocked(status, title)) {
        blocked = true;
        void close();
      }
    }
    if (strict) {
      page.on("popup", (popup) => void popup.close().catch(() => undefined));
      // A form can also target a new window's first navigation.
      await context.route("**/*", async (route) => {
        const req = route.request();
        if (req.isNavigationRequest()) {
          const frame = navigationFrame(req);
          if (!submitted && req.method() !== "GET") earlyPost = true;
          if (!frame || (frame === page.mainFrame() && !allowed(req.url()))) offSite = true;
          if (earlyPost || offSite) {
            await route.abort().catch(() => undefined);
            void close();
            return;
          }
        }
        await route.continue().catch(() => undefined);
      });
      page.on("requestfailed", (req) => {
        const type = req.resourceType();
        if (!submitted || req.method() === "GET" || !["fetch", "xhr", "document"].includes(type) || !allowed(req.url())) return;
        // Navigation often cancels background requests.
        if (type !== "document" && req.failure()?.errorText === "net::ERR_ABORTED") return;
        requestFailed = true;
      });
      // Redirect hops skip routing.
      page.on("framenavigated", (frame) => {
        if (frame === page.mainFrame() && !allowed(frame.url())) {
          offSite = true;
          void close();
        }
      });
      page.on("domcontentloaded", () => {
        if (!submitted) void page.title().then((title) => checkWall(0, title), () => {});
      });
    }
    page.on("response", (res) => {
      const req = res.request();
      if (req.isNavigationRequest() && navigationFrame(res) === page.mainFrame()) {
        lastStatus = res.status();
        if (strict) checkWall(lastStatus, "");
      } else if (submitted && !["GET", "HEAD"].includes(req.method()) && req.resourceType() !== "document") {
        // An AJAX submit can render confirmation text even on a failed POST. Other sites' analytics don't count.
        if (!strict || (["fetch", "xhr"].includes(req.resourceType()) && res.status() >= 400 && allowed(req.url()))) lastStatus = res.status();
      }
    });
    shot = async (name) => {
      if (!artifactsDir || !BIOGUIDE.test(member.bioguide)) return;
      const dir = join(artifactsDir, member.bioguide);
      await mkdir(dir, { recursive: true });
      await page.screenshot({ path: join(dir, name), fullPage: true, type: "jpeg", quality: 60, timeout: timeout() }).catch(() => undefined);
    };
    async function frameFor(item: Item) {
      if (!item.within_frame) return page.mainFrame();
      const handle = await page.waitForSelector(item.within_frame, { timeout: timeout(10_000) });
      const frame = await handle?.contentFrame();
      if (!frame) throw new Error("Frame not found.");
      return frame;
    }

    const want = member.success?.body?.contains;
    let alreadyVisible = false;
    let javascriptSubmit = false;
    let submitButton: Locator | undefined;
    // When the page always shows the success text, only text in an element that the YAML's
    // last step waits for, and that didn't exist before the submit, can confirm delivery.
    const confirmations: string[] = [];
    async function confirmationVisible() {
      for (const selector of confirmations) {
        const el = page.locator(selector).first();
        if (await el.isVisible() && (await el.innerText({ timeout: timeout() })).toLowerCase().includes(String(want).toLowerCase())) return true;
      }
      return false;
    }
    async function successVisible() {
      if (!want) return false;
      const body = page.locator("body");
      const text = await body.innerText({ timeout: timeout() });
      return text.toLowerCase().includes(String(want).toLowerCase()) && (!strict || await body.isVisible());
    }
    async function submit(step: Step, item: Item) {
      const javascript = step.kind === "javascript";
      if (!submitted && await page.locator(CAPTCHA).count()) {
        await shot("filled.jpg");
        return result("captcha", { notes: ["The form shows a CAPTCHA before submitting; a person has to solve it."] });
      }
      await shot(submitted ? `before-click-${step.index}.jpg` : "filled.jpg");
      if (!send) {
        notes.push(`Dry run: stopped before step ${step.index} (${step.kind}) without submitting.`);
        return result("dry_run_ok");
      }
      const frame = await frameFor(item);
      if (!javascript && !item.selector) throw new Error("Missing submit selector.");
      const button = !javascript && item.selector ? frame.locator(item.selector).first() : undefined;
      if (!submitted) {
        if (strict) {
          await button?.waitFor({ state: "visible", timeout: timeout() });
          checkWall(lastStatus ?? 0, await page.title());
          if (!allowed(page.url())) throw new Error("Navigation stopped.");
          if (await page.locator(CAPTCHA).count() || (frame !== page.mainFrame() && await frame.locator(CAPTCHA).count())) {
            return result("captcha");
          }
        }
        alreadyVisible = strict ? await successVisible() : await successVisible().catch(() => false);
        if (alreadyVisible) submitButton = button;
        if (strict && alreadyVisible) {
          const last = member.steps.at(-1);
          for (const { selector, within_frame } of last?.kind === "find" ? last.items : []) {
            if (selector && !within_frame && !(await page.locator(selector).count())) confirmations.push(selector);
          }
        }
        timeout();
        await options.beforeSubmit?.(() => !earlyPost);
        if (earlyPost) return result("error");
        submitted = true;
        if (strict) lastStatus = null;
      }
      timeout();
      if (button && strict) {
        await button.click({ timeout: timeout(), noWaitAfter: true });
      } else if (button) {
        await Promise.all([
          page.waitForLoadState("load", { timeout: timeout(20_000) }).catch(() => undefined),
          button.click({ timeout: timeout() }),
        ]);
      } else {
        javascriptSubmit = true;
        await frame.evaluate(String(item.value));
      }
      // The sender waits for the confirmation below. Polling can keep the page busy indefinitely.
      if (!strict) await page.waitForLoadState("networkidle", { timeout: timeout(15_000) }).catch(() => undefined);
    }

    for (const step of member.steps) {
      options.onStep?.(step);
      timeout();
      switch (step.kind) {
        case "visit": {
          const url = step.url ?? "";
          if (!allowed(url)) return result("error", { notes: [`Won't visit ${url}: only https senate.gov/house.gov pages.`] });
          const res = await page.goto(url, { waitUntil: "domcontentloaded", timeout: timeout(45_000) });
          await page.waitForLoadState("load", { timeout: timeout(10_000) }).catch(() => undefined);
          if (looksBlocked(res?.status() ?? 0, await page.title().catch(() => ""))) return result("blocked", { notes: ["The site showed a bot wall."] });
          break;
        }
        case "wait":
          await sleep(timeout(Math.min(Number(step.items[0]?.value ?? 1) || 1, 15) * 1000), undefined, { signal });
          break;
        case "javascript":
          for (const item of step.items) {
            if (SUBMITS.test(String(item.value))) {
              const stop = await submit(step, item);
              if (stop) return stop;
            } else {
              const frame = await frameFor(item);
              timeout();
              await frame.evaluate(String(item.value));
            }
          }
          break;
        case "find":
          for (const item of step.items) {
            if (!item.selector) throw new Error("Missing selector.");
            const frame = await frameFor(item);
            const wait = Math.min(Number(option(item, "wait")) || 15, 30) * 1000;
            let loc = frame.locator(item.selector);
            if (item.value) loc = loc.filter({ hasText: String(item.value) });
            const ok = await loc.first().waitFor({ state: "visible", timeout: timeout(wait) }).then(() => true, () => false);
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
            if (!item.selector) {
              if (strict) throw new Error("Missing selector.");
              continue;
            }
            const frame = await frameFor(item);
            const loc = frame.locator(item.selector).first();
            const v = valueFor(item, vars);
            try {
              const max = Number(option(item, "max_length"));
              if (strict && v) {
                const attr = await loc.getAttribute("maxlength", { timeout: timeout() });
                if ((max > 0 && v.length > max) || (attr !== null && /^\d+$/.test(attr) && v.length > Number(attr))) {
                  return result("error", {}, String(item.value).startsWith("$") ? String(item.value) : undefined);
                }
              }
              if (step.kind === "fill_in") {
                if (!v && !item.required) continue;
                await loc.fill(!strict && max > 0 ? v.slice(0, max) : v, { timeout: timeout() });
                if (strict && item.value === "$MESSAGE") {
                  const actual = await loc.inputValue({ timeout: timeout() });
                  if (actual.replace(/\r\n/g, "\n") !== v.replace(/\r\n/g, "\n")) return result("error");
                }
              } else if (step.kind === "select") {
                if (!v) continue;
                const wanted = optionValue(item, v);
                if (strict && item.required !== true) {
                  const offered = await loc.evaluate((el, value) => Array.from((el as HTMLSelectElement).options)
                    .some((o) => o.value === value || o.label === value), wanted, { timeout: timeout() });
                  if (!offered) continue;
                }
                await loc.selectOption(wanted, { timeout: timeout(3_000) })
                  .catch(() => loc.selectOption({ label: wanted }, { timeout: timeout(3_000) }));
              } else if (step.kind === "uncheck") {
                await loc.uncheck({ force: true, timeout: timeout() });
              } else {
                await loc.check({ force: true, timeout: timeout() });
              }
            } catch (e) {
              await shot("failed.jpg");
              return result("error", { notes: [`${step.kind} ${item.value ?? ""} (${item.selector}): ${firstLine(e)}`] });
            }
          }
          break;
        case "recaptcha":
          await shot("filled.jpg");
          return result("captcha", { notes: ["The YAML has a reCAPTCHA step; a person has to solve it."] });
        case "click_on": {
          const stop = await submit(step, step.items[0] ?? {});
          if (stop) return stop;
          break;
        }
        default:
          notes.push(`Skipped unknown step "${step.kind}".`);
      }
    }
    if ((javascriptSubmit || (strict && submitted)) && want && !alreadyVisible) {
      // Allow for navigation or AJAX, reserving time to settle and check the result.
      const wait = strict ? Math.max(1, Math.min(15_000 + timeoutMs, timeout(Infinity) - 2_000)) : timeout();
      await page.waitForFunction(
        (text) => document.body?.innerText.toLowerCase().includes(text),
        String(want).toLowerCase(), { timeout: wait },
      ).catch(() => undefined);
    }
    // A form can show success just before its POST fails.
    if (strict && submitted) await sleep(Math.min(1_000, Math.max(0, timeout(Infinity) - 500)), undefined, { signal });
    await shot("after-submit.jpg");
    if (!submitted) return result(send ? "error" : "dry_run_ok", { notes: [...notes, "The YAML has no click_on step."] });
    let found = await (strict && alreadyVisible ? confirmationVisible() : successVisible()).catch(() => false);
    if (found && submitButton && (await submitButton.isVisible().catch(() => false))) {
      found = false;
      notes.push("The success text was already on the page before submitting and the submit button is still there, so delivery isn't confirmed: check after-submit.jpg.");
    }
    const captcha = await page.locator(CAPTCHA).count();
    if (captcha) notes.push("A CAPTCHA is on the page after submitting.");
    timeout();
    if (strict && (captcha || (lastStatus ?? 0) >= 400)) found = false;
    const status = want ? (found ? "delivered" : "not_confirmed") : "submitted";
    notes.push(want ? `Success text "${want}" ${found ? "found" : "not found"} on the page after submitting (HTTP ${lastStatus ?? "?"}).` : "The YAML has no success text to check.");
    return result(status, { httpStatus: lastStatus });
  } catch (e) {
    await shot("failed.jpg").catch(() => undefined);
    return result("error", { notes: [...notes, firstLine(e)] });
  } finally {
    signal?.removeEventListener("abort", close);
    await close();
  }
}
