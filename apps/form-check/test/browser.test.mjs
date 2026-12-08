// Runs the checker in a real browser against a local fixture form.
// Needs Chromium: `npx playwright install chromium`, or FORM_CHECK_CHROMIUM=/path/to/chrome.
import { createServer } from "node:http";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium } from "playwright";
import { parseMember } from "../src/steps.mjs";
import { checkMember } from "../src/check.mjs";

const FORM = `<!doctype html><title>Contact the Senator</title>
<form id="f" method="post" action="/submit">
  <label for="first">First name</label><input id="first" name="first" required>
  <label for="msg">Message</label><textarea id="msg" name="msg" maxlength="500" required></textarea>
  <label for="topic">Topic</label><select id="topic" name="topic" required><option value="">- Select -</option><option value="AGR">Agriculture</option><option value="ENV">Environment</option></select>
  <label for="county">County</label><input id="county" name="county" required>
  <label for="newsletter">Newsletter</label><input type="checkbox" id="newsletter" name="newsletter">
  <button id="go" type="submit">Send</button>
</form>
<div id="late"></div>
<script>setTimeout(() => { document.getElementById('late').innerHTML = '<input id="late-field">'; }, 300)</script>`;

let server;
let base;
let posts = 0;
let browser;

beforeAll(async () => {
  server = createServer((req, res) => {
    if (req.method !== "GET") posts++;
    if (req.url === "/blocked") return res.writeHead(403, { "content-type": "text/html" }).end("<title>Access Denied</title>");
    if (req.url === "/gone") return res.writeHead(404).end("nope");
    res.writeHead(200, { "content-type": "text/html" }).end(FORM);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({ executablePath: process.env.FORM_CHECK_CHROMIUM || undefined, args: ["--no-sandbox"] });
});
afterAll(async () => {
  await browser?.close();
  server?.close();
});

const member = (steps, url = "/contact") =>
  parseMember(`bioguide: X000001\ncontact_form:\n  method: post\n  action: ""\n  steps:\n    - visit: "${base}${url}"\n${steps}`);

describe("checkMember", () => {
  it("finds missing fields, changed options and new required fields, and never submits", async () => {
    const m = member(`    - javascript:
        - value: "document.getElementById('f').submit()"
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
    const r = await checkMember(browser, m, { artifactsDir: dir, fieldTimeoutMs: 1500 });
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
    expect(posts).toBe(0);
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
    const r = await checkMember(browser, m, { fieldTimeoutMs: 1500 });
    expect(r.problems).toEqual([]);
    expect(r.status).toBe("ok");
  }, 30_000);

  it("reports bot walls as blocked and missing pages as broken", async () => {
    expect((await checkMember(browser, member("", "/blocked"))).status).toBe("blocked");
    const gone = await checkMember(browser, member("", "/gone"));
    expect(gone.status).toBe("broken");
    expect(gone.problems[0].kind).toBe("page_gone");
  }, 30_000);
});
