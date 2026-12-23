// Runs the checker in a real browser against a local fixture form.
// Needs Chromium: `npx playwright install chromium`, or FORM_CHECK_CHROMIUM=/path/to/chrome.
import { createServer } from "node:http";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium } from "playwright";
import { parseMember } from "@dio/form-filler/steps";
import { checkMember } from "../src/check.mjs";

const FORM = `<!doctype html><title>Contact the Senator</title>
<form id="f" method="post" action="/submit">
  <label for="first">First name</label><input id="first" name="first" required>
  <label for="msg">Message</label><textarea id="msg" name="msg" maxlength="500" required></textarea>
  <label for="topic">Topic</label><select id="topic" name="topic" required><option value="">- Select -</option><option value="AGR">Agriculture</option><option value="ENV">Environment</option></select>
  <label for="county">County</label><input id="county" name="county" required>
  <label for="state">State</label><select id="state" name="state" required><option value="">Choose</option><option value="CA" selected>California</option></select>
  <label for="newsletter">Newsletter</label><input type="checkbox" id="newsletter" name="newsletter">
  <button id="go" type="submit">Send</button>
</form>
<form id="g" method="get" action="/get-submit"><input id="q" name="q"><button id="gbtn">Go</button></form>
<div id="late"></div>
<script>setTimeout(() => { document.getElementById('late').innerHTML = '<input id="late-field">'; }, 300)</script>`;

let server;
let base;
let writes = 0;
const sawSample = [];
let browser;

beforeAll(async () => {
  server = createServer((req, res) => {
    if (req.method !== "GET") writes++;
    if (decodeURIComponent(req.url).includes("form-check")) sawSample.push(req.url);
    if (req.url.startsWith("/get-submit")) sawSample.push(req.url);
    if (req.url === "/blocked") return res.writeHead(403, { "content-type": "text/html" }).end("<title>Access Denied</title>");
    if (req.url === "/gone") return res.writeHead(404).end("nope");
    res.writeHead(200, { "content-type": "text/html" }).end(FORM);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({ executablePath: process.env.FORM_CHECK_CHROMIUM || undefined, chromiumSandbox: process.env.FORM_CHECK_SANDBOX !== "0" });
});
afterAll(async () => {
  await browser?.close();
  server?.close();
});

const member = (steps, url = "/contact") =>
  parseMember(`bioguide: X000001\ncontact_form:\n  method: post\n  action: ""\n  steps:\n    - visit: "${url.startsWith("http") || url.startsWith("stub") ? url : base + url}"\n${steps}`);
const check = (m, opts = {}) => checkMember(browser, m, { fieldTimeoutMs: 1500, allowHosts: [new URL(base).host], ...opts });

describe("checkMember", () => {
  it("finds missing fields, changed options and new required fields, and never submits", async () => {
    const m = member(`    - javascript:
        # Written so it doesn't look like a submit: the in-page guard must still stop it.
        - value: "var f = document.getElementById('f'); f['sub' + 'mit'](); f['request' + 'Submit']();"
    - find:
        - selector: "#late-field"
    - fill_in:
        - name: first
          selector: "#first"
          value: $NAME_FIRST
          required: true
        - name: last
          selector: "#last"
          value: $NAME_LAST
          required: true
        - name: street2
          selector: "#street2"
          value: $ADDRESS_STREET_2
        - name: msg
          selector: "#msg"
          value: $MESSAGE
          required: true
          options:
            max_length: 2000
    - select:
        - name: topic
          selector: "#topic"
          value: $TOPIC
          options:
            Agriculture: AGR
            Health: HEA
    - check:
        - name: newsletter
          selector: "#newsletter"
    - click_on:
        - selector: "#go"
`);
    const dir = await mkdtemp(join(tmpdir(), "form-check-"));
    const r = await check(m, { artifactsDir: dir });
    const by = (kind) => r.problems.filter((p) => p.kind === kind);
    expect(r.status).toBe("broken");
    expect(by("missing").map((p) => [p.selector, p.severity])).toEqual([
      ["#last", "broken"],
      ["#street2", "warning"],
    ]);
    expect(by("options_changed")[0].missing).toEqual(["Health: HEA"]);
    expect(by("options_changed")[0].added).toEqual(["Environment: ENV"]);
    expect(by("max_length")).toHaveLength(1);
    expect(by("new_required_field").map((p) => p.selector)).toEqual(["#county"]);
    expect(writes).toBe(0);
    expect(sawSample).toEqual([]);
    expect(r.notes.join(" ")).toMatch(/Blocked/);
    expect(await readFile(join(dir, "X000001", "form.html"), "utf8")).toContain('id="county"');
  }, 30_000);

  it("passes a YAML that matches the form", async () => {
    const m = member(`    - fill_in:
        - { name: first, selector: "#first", value: $NAME_FIRST, required: true }
        - { name: msg, selector: "#msg", value: $MESSAGE, required: true, options: { max_length: 500 } }
        - { name: county, selector: "#county", value: $ADDRESS_COUNTY, required: true }
    - select:
        - { name: topic, selector: "#topic", value: $TOPIC, options: { Agriculture: AGR, Environment: ENV } }
    - click_on:
        - selector: "#go"
`);
    const r = await check(m);
    expect(r.problems).toEqual([]);
    expect(r.status).toBe("ok");
  }, 30_000);

  it("reports bot walls as blocked and missing pages as broken", async () => {
    expect((await check(member("", "/blocked"))).status).toBe("blocked");
    const gone = await check(member("", "/gone"));
    expect(gone.status).toBe("broken");
    expect(gone.problems[0].kind).toBe("page_gone");
  }, 30_000);

  it("never sends sample data: GET forms, fetch, beacons and javascript clicks are all stopped", async () => {
    const m = member(`    - fill_in:
        - { name: q, selector: "#q", value: $EMAIL, required: true }
        - { name: first, selector: "#first", value: $NAME_FIRST, required: true }
    - javascript:
        - value: "document.getElementById('g').submit(); fetch('/ajax', { method: 'POST', body: 'x' }); fetch('/leak?e=' + document.getElementById('q').value); navigator.sendBeacon('/beacon', 'x');"
    - javascript:
        - value: "document.querySelector('#go').click()"
    - fill_in:
        - { name: msg, selector: "#msg", value: $MESSAGE, required: true }
`);
    writes = 0;
    sawSample.length = 0;
    const r = await check(m);
    await new Promise((res) => setTimeout(res, 500));
    expect(writes).toBe(0);
    expect(sawSample).toEqual([]);
    // It stopped before the javascript click, so the later step counts as a multi-step form.
    expect(r.notes.join(" ")).toMatch(/clicks or submits/);
    expect(r.status).toBe("incomplete");
  }, 30_000);

  it("skips CWC stubs and refuses non-office URLs", async () => {
    expect((await check(member("", "stubforcwc"))).status).toBe("skipped");
    const r = await checkMember(browser, member("", "/contact"), { fieldTimeoutMs: 1500 });
    expect(r.status).toBe("incomplete");
    expect(r.notes[0]).toMatch(/only https pages/);
  }, 30_000);
});
