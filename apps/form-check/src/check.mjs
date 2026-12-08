// Runs a member's form steps in a real browser, without ever submitting:
// it fills fields with sample data, checks every selector and option list the
// YAML relies on, stops at the first click_on (the submit), and then looks for
// required fields on the page that the YAML doesn't know about.
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { compareOptions, expectedOptions, looksBlocked, sampleValue, severityForMissing, statusFor } from "./steps.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function frameFor(page, item) {
  if (!item?.within_frame) return page.mainFrame();
  const handle = await page.waitForSelector(item.within_frame, { timeout: 10_000 }).catch(() => null);
  return (await handle?.contentFrame()) ?? null;
}

async function locate(frame, selector, timeout) {
  const loc = frame.locator(selector).first();
  try {
    await loc.waitFor({ state: "attached", timeout });
  } catch {
    return { loc, found: false, visible: false };
  }
  return { loc, found: true, visible: await loc.isVisible().catch(() => false) };
}

/**
 * @param {import('playwright').Browser} browser
 * @param {{ bioguide: string, steps: any[] }} member
 * @param {{ artifactsDir?: string, fieldTimeoutMs?: number, navTimeoutMs?: number }} opts
 */
export async function checkMember(browser, member, { artifactsDir, fieldTimeoutMs = 8_000, navTimeoutMs = 45_000 } = {}) {
  const problems = [];
  const notes = [];
  const add = (p) => problems.push(p);
  let blocked = false;
  let url = null;
  let stoppedAt = null;
  let blockedSubmits = 0;
  const context = await browser.newContext({
    userAgent:
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36",
    viewport: { width: 1280, height: 1600 },
  });
  // Belt and braces: we never click submit, but a javascript step could submit
  // the form. Block any POST navigation, and any request carrying the sample
  // data we typed (AJAX submissions), so nothing ever reaches the office.
  await context.route("**/*", (route) => {
    const req = route.request();
    if (req.method() !== "GET" && req.method() !== "HEAD") {
      const raw = (req.postData() ?? "").replace(/\+/g, " ");
      let body = raw;
      try {
        body = decodeURIComponent(raw);
      } catch {
        /* keep raw */
      }
      if (req.isNavigationRequest() || body.includes("form-check@example.com") || body.includes("automated check that this form")) {
        blockedSubmits++;
        // A 204 keeps the browser on the current page (an abort would show an error page).
        return route.fulfill({ status: 204, body: "" });
      }
    }
    return route.continue();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(fieldTimeoutMs);
  const selectors = [];

  try {
    outer: for (const step of member.steps) {
      switch (step.kind) {
        case "visit": {
          let res;
          try {
            res = await page.goto(step.url, { waitUntil: "domcontentloaded", timeout: navTimeoutMs });
          } catch (e) {
            add({ severity: "broken", kind: "visit_failed", step: step.index, detail: `Couldn't load ${step.url}: ${e.message.split("\n")[0]}` });
            break outer;
          }
          await page.waitForLoadState("load", { timeout: 10_000 }).catch(() => undefined);
          url = page.url();
          const status = res?.status() ?? 0;
          const title = await page.title().catch(() => "");
          if (looksBlocked(status, title)) {
            blocked = true;
            notes.push(`The site answered ${status} "${title}" (bot protection), so the form couldn't be checked from here.`);
            break outer;
          }
          if (status >= 400) {
            add({ severity: "broken", kind: "page_gone", step: step.index, detail: `${step.url} returned HTTP ${status}. The form may have moved.` });
            break outer;
          }
          break;
        }
        case "wait": {
          const secs = Number(step.items[0]?.value ?? step.items[0] ?? 1);
          await sleep(Math.min(Number.isFinite(secs) ? secs : 1, 10) * 1000);
          break;
        }
        case "javascript": {
          for (const item of step.items) {
            const frame = await frameFor(page, item);
            try {
              await frame?.evaluate(String(item.value));
            } catch (e) {
              add({ severity: "warning", kind: "javascript_error", step: step.index, detail: `The YAML's javascript step threw: ${e.message.split("\n")[0]}` });
            }
          }
          break;
        }
        case "find": {
          for (const item of step.items) {
            const frame = await frameFor(page, item);
            const wait = Number(item.options?.wait);
            const timeout = Math.min(Number.isFinite(wait) && wait > 0 ? wait : 10, 30) * 1000;
            selectors.push(item.selector);
            const r = frame ? await locate(frame, item.selector, timeout) : { found: false };
            if (!r.found) add({ severity: "broken", kind: "missing", step: step.index, selector: item.selector, detail: `find: ${item.selector} never appeared.` });
          }
          break;
        }
        case "fill_in":
        case "select":
        case "check":
        case "uncheck":
        case "choose": {
          for (const item of step.items) {
            if (!item.selector) continue;
            selectors.push(item.selector);
            const frame = await frameFor(page, item);
            const r = frame ? await locate(frame, item.selector, fieldTimeoutMs) : { found: false };
            const label = `${step.kind} ${item.value ?? ""} (${item.selector})`;
            if (!r.found) {
              add({ severity: severityForMissing(step.kind, item), kind: "missing", step: step.index, selector: item.selector, field: item.value ?? null, detail: `${label}: no element matches.` });
              continue;
            }
            if (!r.visible && step.kind !== "choose" && step.kind !== "check" && step.kind !== "uncheck") {
              add({ severity: severityForMissing(step.kind, item), kind: "hidden", step: step.index, selector: item.selector, field: item.value ?? null, detail: `${label}: element exists but is hidden, so it can't be filled.` });
              continue;
            }
            try {
              if (step.kind === "fill_in") {
                const v = sampleValue(item);
                if (v || item.required) await r.loc.fill(v, { timeout: 5_000 });
                if (item.value === "$MESSAGE") {
                  const max = await r.loc.getAttribute("maxlength");
                  const yamlMax = Number(item.options?.max_length);
                  if (max && Number(max) > 0 && (!yamlMax || Number(max) < yamlMax)) {
                    add({ severity: "warning", kind: "max_length", step: step.index, selector: item.selector, detail: `The message box now allows ${max} characters; the YAML says ${yamlMax || "no limit"}.` });
                  }
                }
              } else if (step.kind === "select") {
                const pageOptions = await r.loc.evaluate((el) => Array.from(el.options ?? []).map((o) => ({ value: o.value, text: o.textContent ?? "" })));
                const expected = expectedOptions(item);
                if (expected) {
                  const { missing, added } = compareOptions(expected, pageOptions);
                  if (missing.length) {
                    add({
                      severity: "broken",
                      kind: "options_changed",
                      step: step.index,
                      selector: item.selector,
                      field: item.value ?? null,
                      missing: missing.map((m) => (m.label === m.value ? m.value : `${m.label}: ${m.value}`)),
                      added: added.map((a) => (a.text.trim() === a.value ? a.value : `${a.text.trim()}: ${a.value}`)).slice(0, 50),
                      detail: `${label}: ${missing.length} option(s) in the YAML are no longer on the form.`,
                    });
                  } else if (added.length && item.value === "$TOPIC") {
                    add({ severity: "warning", kind: "options_added", step: step.index, selector: item.selector, field: item.value, added: added.map((a) => `${a.text.trim()}: ${a.value}`).slice(0, 50), detail: `${label}: the form has ${added.length} new topic option(s).` });
                  }
                }
                const v = sampleValue(item);
                if (v) {
                  await r.loc.selectOption(v, { timeout: 3_000 }).catch(() => r.loc.selectOption({ label: v }, { timeout: 3_000 }).catch(() => undefined));
                }
              } else if (step.kind === "check" || step.kind === "choose") {
                await r.loc.check({ force: true, timeout: 3_000 }).catch(() => undefined);
              } else if (step.kind === "uncheck") {
                await r.loc.uncheck({ force: true, timeout: 3_000 }).catch(() => undefined);
              }
            } catch (e) {
              add({ severity: "warning", kind: "interaction_failed", step: step.index, selector: item.selector, detail: `${label}: ${e.message.split("\n")[0]}` });
            }
          }
          break;
        }
        case "recaptcha":
          notes.push("The form uses reCAPTCHA; Phantom's admins solve those offline.");
          break;
        case "click_on": {
          const item = step.items[0] ?? {};
          if (item.selector) {
            selectors.push(item.selector);
            const frame = await frameFor(page, item);
            const r = frame ? await locate(frame, item.selector, fieldTimeoutMs) : { found: false };
            if (!r.found || !r.visible) {
              add({ severity: "broken", kind: "missing", step: step.index, selector: item.selector, detail: `click_on ${item.selector}: the submit button ${r.found ? "is hidden" : "is gone"}.` });
            }
          }
          stoppedAt = step.index;
          notes.push(`Stopped before step ${step.index} (click_on) without submitting.`);
          break outer;
        }
        default:
          notes.push(`Skipped unknown step "${step.kind}".`);
      }
    }

    if (!blocked && stoppedAt !== null) {
      const unknown = await page
        .evaluate((sels) => {
          const known = new Set();
          for (const s of sels) {
            try {
              document.querySelectorAll(s).forEach((el) => known.add(el));
            } catch {
              /* invalid selector for querySelectorAll */
            }
          }
          const anchor = [...known].find((el) => el.closest("form"));
          const root = anchor?.closest("form") ?? document;
          const fields = root.querySelectorAll("input, select, textarea");
          const out = [];
          for (const el of fields) {
            const type = (el.getAttribute("type") ?? "").toLowerCase();
            if (["hidden", "submit", "button", "image", "reset"].includes(type)) continue;
            const required = el.required || el.getAttribute("aria-required") === "true";
            if (!required || known.has(el)) continue;
            // Radios and checkboxes in a group count as known if any member is.
            if ((type === "radio" || type === "checkbox") && el.name && [...known].some((k) => k.name === el.name)) continue;
            const style = getComputedStyle(el);
            const visible = el.offsetParent !== null && style.visibility !== "hidden" && style.display !== "none";
            if (!visible && type !== "radio" && type !== "checkbox") continue;
            const label = (el.labels?.[0]?.textContent ?? el.getAttribute("aria-label") ?? el.getAttribute("placeholder") ?? "").replace(/\s+/g, " ").trim();
            out.push({ name: el.name || null, id: el.id || null, tag: el.tagName.toLowerCase(), type: type || null, label: label.slice(0, 120) });
          }
          return out;
        }, selectors.filter(Boolean))
        .catch(() => []);
      for (const f of unknown) {
        add({
          severity: "broken",
          kind: "new_required_field",
          selector: f.id ? `#${f.id}` : f.name ? `[name="${f.name}"]` : f.tag,
          detail: `The form has a required ${f.tag}${f.type ? ` (${f.type})` : ""} the YAML doesn't fill: "${f.label || f.name || f.id}".`,
        });
      }
    } else if (!blocked && !problems.some((p) => p.kind === "visit_failed" || p.kind === "page_gone")) {
      notes.push("The YAML has no click_on step.");
    }

    if (blockedSubmits) notes.push(`Blocked ${blockedSubmits} attempt(s) by the page or a javascript step to submit the form.`);

    if (artifactsDir) {
      const dir = join(artifactsDir, member.bioguide);
      await mkdir(dir, { recursive: true });
      await page.screenshot({ path: join(dir, "page.jpg"), fullPage: true, type: "jpeg", quality: 60 }).catch(() => undefined);
      // The form's HTML (or the page's, minus scripts) so a fix can be written without opening the site.
      const html = await page
        .evaluate((sels) => {
          let anchor = null;
          for (const s of sels) {
            try {
              anchor = document.querySelector(s);
            } catch {
              /* ignore */
            }
            if (anchor?.closest("form")) break;
          }
          const root = anchor?.closest("form") ?? document.querySelector("main form, form") ?? document.body;
          const clone = root.cloneNode(true);
          clone.querySelectorAll("script, style, svg, noscript").forEach((n) => n.remove());
          return `<!-- ${location.href} -->\n${clone.outerHTML}`;
        }, selectors.filter(Boolean))
        .catch(() => "");
      if (html) await writeFile(join(dir, "form.html"), html.slice(0, 1_000_000));
    }
  } finally {
    await context.close().catch(() => undefined);
  }

  return { bioguide: member.bioguide, url, status: statusFor(problems, { blocked }), problems, notes, checkedAt: new Date().toISOString() };
}
