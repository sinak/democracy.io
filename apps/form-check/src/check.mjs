// Runs a member's form steps in a real browser, without ever submitting:
// it fills fields with sample data, checks every selector and option list the
// YAML relies on, stops at the first click_on (the submit), and then looks for
// required fields on the page that the YAML doesn't know about.
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { BIOGUIDE, FIELD_STEPS, SUBMITS, allowedUrl, compareOptions, expectedOptions, isStub, looksBlocked, sampleValue, severityForMissing, statusFor } from "@dio/form-filler/steps";

// Runs in every page and frame before the site's own scripts: nothing can
// submit a form or send a beacon, whatever a page script or YAML step tries.
const NO_SUBMIT = `(() => {
  const blocked = () => { window.__dioBlockedSubmits = (window.__dioBlockedSubmits || 0) + 1; };
  HTMLFormElement.prototype.submit = function () { blocked(); };
  HTMLFormElement.prototype.requestSubmit = function () { blocked(); };
  document.addEventListener("submit", (e) => { e.preventDefault(); e.stopImmediatePropagation(); blocked(); }, true);
  if (navigator.sendBeacon) navigator.sendBeacon = () => { blocked(); return true; };
})();`;

const SAMPLE_MARKERS = ["form-check@example.com", "form-check%40example.com", "automated check that this form", "automated+check+that+this+form", "automated%20check"];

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
export async function checkMember(browser, member, { artifactsDir, fieldTimeoutMs = 8_000, navTimeoutMs = 45_000, allowHosts = [] } = {}) {
  if (isStub(member)) {
    return { bioguide: member.bioguide, url: null, status: "skipped", problems: [], notes: ["This office takes messages through CWC, not a web form."], checkedAt: new Date().toISOString() };
  }
  const problems = [];
  const notes = [];
  const add = (p) => problems.push(p);
  let blocked = false;
  let url = null;
  let stoppedAt = null;
  let blockedSubmits = 0;
  let incomplete = false;
  let filling = false;
  const context = await browser.newContext({
    userAgent:
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36",
    viewport: { width: 1280, height: 1600 },
    serviceWorkers: "block",
  });
  await context.addInitScript(NO_SUBMIT);
  // No WebSockets at all: a page could send form data over one.
  await context.routeWebSocket(/.*/, (ws) => ws.close());
  // Once we start filling fields, no request may write anything: every
  // non-GET request is answered locally with a 204 (which also keeps the
  // browser on the page), and so is any GET carrying the sample data.
  await context.route("**/*", (route) => {
    const req = route.request();
    const write = req.method() !== "GET" && req.method() !== "HEAD";
    let url = req.url();
    try {
      url = decodeURIComponent(url);
    } catch {
      /* keep raw */
    }
    if ((filling && write) || (write && req.isNavigationRequest()) || SAMPLE_MARKERS.some((m) => url.includes(m) || (req.postData() ?? "").includes(m))) {
      blockedSubmits++;
      return route.fulfill({ status: 204, body: "" });
    }
    return route.continue();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(fieldTimeoutMs);
  const selectors = [];
  const frameSelectors = new Set();

  try {
    outer: for (const step of member.steps) {
      switch (step.kind) {
        case "visit": {
          if (!allowedUrl(step.url, allowHosts)) {
            incomplete = true;
            notes.push(`Not visiting ${step.url}: only https pages on senate.gov or house.gov are checked.`);
            break outer;
          }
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
          const secs = Number(step.items[0]?.value ?? 1);
          await sleep(Math.min(Number.isFinite(secs) ? secs : 1, 10) * 1000);
          break;
        }
        case "javascript": {
          if (step.items.some((item) => SUBMITS.test(String(item.value ?? "")))) {
            stoppedAt = step.index;
            notes.push(`Stopped before step ${step.index} (a javascript step that clicks or submits) without running it.`);
            break outer;
          }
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
            let visible = false;
            if (frame) visible = await frame.locator(item.selector).first().waitFor({ state: "visible", timeout }).then(() => true, () => false);
            if (!visible) add({ severity: "broken", kind: "missing", step: step.index, selector: item.selector, detail: `find: ${item.selector} never became visible.` });
          }
          break;
        }
        case "fill_in":
        case "select":
        case "check":
        case "uncheck":
        case "choose": {
          filling = true;
          for (const item of step.items) {
            if (!item.selector) continue;
            selectors.push(item.selector);
            if (item.within_frame) frameSelectors.add(item.within_frame);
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
                  await r.loc.selectOption(v, { timeout: 3_000 }).catch(() => r.loc.selectOption({ label: v }, { timeout: 3_000 }));
                }
              } else if (step.kind === "check" || step.kind === "choose") {
                await r.loc.check({ force: true, timeout: 3_000 });
              } else if (step.kind === "uncheck") {
                await r.loc.uncheck({ force: true, timeout: 3_000 });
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
            } else if (item.value) {
              const text = await r.loc.evaluate((el) => `${el.textContent ?? ""} ${el.value ?? ""}`).catch(() => "");
              if (!text.toLowerCase().includes(String(item.value).toLowerCase())) {
                add({ severity: "warning", kind: "button_text", step: step.index, selector: item.selector, detail: `click_on ${item.selector}: the button now says "${text.trim().slice(0, 40)}", not "${item.value}".` });
              }
            }
          }
          stoppedAt = step.index;
          notes.push(`Stopped before step ${step.index} (click_on) without submitting.`);
          break outer;
        }
        default:
          incomplete = true;
          notes.push(`Skipped unknown step "${step.kind}".`);
      }
    }

    const laterFields = stoppedAt !== null && member.steps.some((st) => st.index > stoppedAt && FIELD_STEPS.has(st.kind));
    if (laterFields) {
      incomplete = true;
      notes.push("This is a multi-step form: fields after the first button weren't checked, and new required fields weren't looked for.");
    }
    if (!blocked && stoppedAt !== null && !laterFields) {
      const frames = [page.mainFrame()];
      for (const sel of frameSelectors) {
        const f = await frameFor(page, { within_frame: sel });
        if (f) frames.push(f);
      }
      for (const frame of frames) {
        const unknown = await frame.evaluate(scanForUnknownRequired, selectors.filter(Boolean)).catch(() => []);
        for (const f of unknown) {
          add({
            severity: "broken",
            kind: "new_required_field",
            selector: f.id ? `#${f.id}` : f.name ? `[name="${f.name}"]` : f.tag,
            detail: `The form has a required ${f.tag}${f.type ? ` (${f.type})` : ""} the YAML doesn't fill: "${f.label || f.name || f.id}".`,
          });
        }
      }
    } else if (!blocked && stoppedAt === null && !incomplete && !problems.some((p) => p.kind === "visit_failed" || p.kind === "page_gone")) {
      notes.push("The YAML has no click_on step.");
    }

    blockedSubmits += await page.evaluate(() => window.__dioBlockedSubmits ?? 0).catch(() => 0);
    if (blockedSubmits) notes.push(`Blocked ${blockedSubmits} attempt(s) by the page or a javascript step to submit the form.`);

    if (artifactsDir && BIOGUIDE.test(member.bioguide)) {
      const dir = join(artifactsDir, member.bioguide);
      await mkdir(dir, { recursive: true });
      await page.screenshot({ path: join(dir, "page.jpg"), fullPage: true, type: "jpeg", quality: 60 }).catch(() => undefined);
      const frames = [page.mainFrame(), ...(await Promise.all([...frameSelectors].map((sel) => frameFor(page, { within_frame: sel })))).filter(Boolean)];
      const parts = [];
      for (const frame of frames) {
        const html = await frame.evaluate(formHtml, selectors.filter(Boolean)).catch(() => "");
        if (html) parts.push(html);
      }
      if (parts.length) await writeFile(join(dir, "form.html"), parts.join("\n\n").slice(0, 1_000_000));
    }
  } finally {
    await context.close().catch(() => undefined);
  }

  return { bioguide: member.bioguide, url, status: statusFor(problems, { blocked, incomplete }), problems, notes, checkedAt: new Date().toISOString() };
}

/** In the page: required, visible, empty fields in the YAML's form that no YAML selector covers. */
function scanForUnknownRequired(sels) {
  const known = new Set();
  for (const s of sels) {
    try {
      document.querySelectorAll(s).forEach((el) => known.add(el));
    } catch {
      /* not valid for querySelectorAll */
    }
  }
  const forms = new Map();
  for (const el of known) {
    const f = el.closest("form");
    if (f) forms.set(f, (forms.get(f) ?? 0) + 1);
  }
  const root = [...forms.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  if (!root) return [];
  const out = [];
  for (const el of root.querySelectorAll("input, select, textarea")) {
    const type = (el.getAttribute("type") ?? "").toLowerCase();
    if (["hidden", "submit", "button", "image", "reset"].includes(type)) continue;
    const required = el.required || el.getAttribute("aria-required") === "true";
    if (!required || known.has(el)) continue;
    if ((type === "radio" || type === "checkbox") && el.name && [...known].some((k) => k.name === el.name)) continue;
    // Already filled in by the site (e.g. a State select preset to the senator's state): Phantom never needs to touch it.
    if (type !== "radio" && type !== "checkbox" && el.value) continue;
    const style = getComputedStyle(el);
    const visible = el.offsetParent !== null && style.visibility !== "hidden" && style.display !== "none";
    if (!visible && type !== "radio" && type !== "checkbox") continue;
    const label = (el.labels?.[0]?.textContent ?? el.getAttribute("aria-label") ?? el.getAttribute("placeholder") ?? "").replace(/\s+/g, " ").trim();
    out.push({ name: el.name || null, id: el.id || null, tag: el.tagName.toLowerCase(), type: type || null, label: label.slice(0, 120) });
  }
  return out;
}

/** In the page: the HTML of the form the YAML targets, without scripts, comments or hidden values. */
function formHtml(sels) {
  const counts = new Map();
  for (const s of sels) {
    let els = [];
    try {
      els = document.querySelectorAll(s);
    } catch {
      /* ignore */
    }
    for (const el of els) {
      const f = el.closest("form");
      if (f) counts.set(f, (counts.get(f) ?? 0) + 1);
    }
  }
  const forms = [...document.querySelectorAll("form")];
  // Prefer the form the YAML's selectors point into; else the form with the most fields (not a search box).
  const best =
    [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ??
    forms.sort((a, b) => b.querySelectorAll("input, select, textarea").length - a.querySelectorAll("input, select, textarea").length)[0] ??
    document.body;
  const clone = best.cloneNode(true);
  clone.querySelectorAll("script, style, svg, noscript, iframe").forEach((n) => n.remove());
  clone.querySelectorAll('input[type="hidden"]').forEach((n) => n.removeAttribute("value"));
  const walker = document.createTreeWalker(clone, NodeFilter.SHOW_COMMENT);
  const comments = [];
  while (walker.nextNode()) comments.push(walker.currentNode);
  comments.forEach((c) => c.remove());
  return `<!-- ${location.origin}${location.pathname} -->\n${clone.outerHTML}`;
}
