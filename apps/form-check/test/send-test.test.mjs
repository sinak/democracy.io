// Runs send-test against a local fixture form: fills it from the YAML, submits, checks the success text.
import { createServer } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium } from "playwright";
import { parseMember } from "../src/steps.mjs";
import { checkIdentity, sendTest, variablesFor } from "../src/send-test.mjs";

const FORM = `<!doctype html><title>Contact</title>
<form method="post" action="/submit">
  <select id="prefix" name="prefix" required><option value="">-</option><option value="MR">Mr.</option><option value="MS">Ms.</option></select>
  <input id="first" name="first" required><input id="zip" name="zip" required><input id="phone" name="phone">
  <select id="topic" name="topic"><option value="">-</option><option value="TEL">Telecommunications</option></select>
  <textarea id="msg" name="msg" required></textarea>
  <button id="go" type="submit">Send</button>
</form>`;
const INTRO_FORM = "<p>Thank you for your message, we read them all.</p>" + FORM;
const CAPTCHA_FORM = FORM.replace("<button", '<div class="g-recaptcha"></div><button');

let server, base, browser;
let posts = [];
beforeAll(async () => {
  server = createServer((req, res) => {
    if (req.method === "POST") {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        posts.push(new URLSearchParams(body));
        res.writeHead(200, { "content-type": "text/html" }).end("<h2>Thank you for your message</h2>");
      });
      return;
    }
    if (req.url === "/intro") return res.writeHead(200, { "content-type": "text/html" }).end(INTRO_FORM);
    if (req.url === "/intro-stuck") return res.writeHead(200, { "content-type": "text/html" }).end(INTRO_FORM.replace('method="post" action="/submit"', 'onsubmit="event.preventDefault()"'));
    res.writeHead(200, { "content-type": "text/html" }).end(req.url === "/captcha" ? CAPTCHA_FORM : FORM);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({ executablePath: process.env.FORM_CHECK_CHROMIUM || undefined, chromiumSandbox: process.env.FORM_CHECK_SANDBOX !== "0" });
});
afterAll(async () => {
  await browser?.close();
  server?.close();
});

const id = { prefix: "Mr.", first: "Sina", last: "Test", email: "test@democracy.io", phone: "202-555-0123", street: "1 Main St", city: "Town", state: "IA", zip5: "50309", zip4: "9998", subject: "TEST - please ignore", message: "This is a test.", topic: "TEL" };
const member = (path = "/contact") =>
  parseMember(`bioguide: X000001
contact_form:
  steps:
    - visit: "${base}${path}"
    - fill_in:
        - selector: "#first"
          value: $NAME_FIRST
          required: true
        - selector: "#zip"
          value: $ADDRESS_ZIP_PLUS_4
          required: true
        - selector: "#msg"
          value: $MESSAGE
          required: true
    - select:
        - selector: "#prefix"
          value: $NAME_PREFIX
          options:
            Mr.: MR
            Ms.: MS
        - selector: "#topic"
          value: $TOPIC
          options:
            Telecommunications: TEL
    - click_on:
        - selector: "#go"
    - find:
        - selector: h2
          value: Thank you
  success:
    headers:
      status: 200
    body:
      contains: Thank you for your message
`);
const run = (m, opts) => sendTest(browser, m, variablesFor(id), { allowHosts: [new URL(base).host], timeoutMs: 3000, ...opts });

describe("sendTest", () => {
  it("refuses a subject that isn't a test", () => {
    expect(checkIdentity({ ...id, subject: "Hello" })).toContain('The subject must start with "TEST" so the office knows to ignore it.');
    expect(checkIdentity(id)).toEqual([]);
  });

  it("stops before submitting on a dry run", async () => {
    posts = [];
    const r = await run(member(), { send: false });
    expect(r.status).toBe("dry_run_ok");
    expect(posts).toHaveLength(0);
  });

  it("submits with the YAML's values and confirms the success text", async () => {
    posts = [];
    const r = await run(member(), { send: true });
    expect(r.status).toBe("delivered");
    expect(r.sent).toBe(true);
    expect(posts).toHaveLength(1);
    expect(posts[0].get("prefix")).toBe("MR");
    expect(posts[0].get("zip")).toBe("50309-9998");
    expect(posts[0].get("topic")).toBe("TEL");
  });

  it("doesn't count success text that was on the page before submitting", async () => {
    const m = (p) => ({ ...member(p), steps: member(p).steps.filter((st) => st.kind !== "find") });
    expect((await run(m("/intro"), { send: true })).status).toBe("delivered");
    const stuck = await run(m("/intro-stuck"), { send: true });
    expect(stuck.status).toBe("not_confirmed");
  });

  it("treats a javascript click as the submit: a dry run stops before it, --send runs it once", async () => {
    const js = (p) => {
      const m = member(p);
      const i = m.steps.findIndex((st) => st.kind === "click_on");
      return { ...m, steps: m.steps.map((st, n) => (n === i ? { ...st, kind: "javascript", items: [{ value: "document.querySelector('#go').click()" }] } : st)) };
    };
    posts = [];
    const dry = await run(js(), { send: false });
    expect(dry.status).toBe("dry_run_ok");
    expect(dry.notes.join(" ")).toContain("javascript step that clicks or submits");
    expect(posts).toHaveLength(0);
    const sent = await run(js(), { send: true });
    expect(sent.status).toBe("delivered");
    expect(sent.sent).toBe(true);
    expect(posts).toHaveLength(1);
  });

  it("never posts on a dry run, even when a javascript step submits in a way it doesn't recognise", async () => {
    const m = member();
    const i = m.steps.findIndex((st) => st.kind === "click_on");
    const sneaky = { ...m, steps: [...m.steps.slice(0, i), { ...m.steps[i], kind: "javascript", items: [{ value: "HTMLFormElement.prototype['sub' + 'mit'].call(document.forms[0])" }] }] };
    posts = [];
    const r = await run(sneaky, { send: false });
    expect(r.status).toBe("dry_run_ok");
    expect(posts).toHaveLength(0);
  });

  it("stops at a CAPTCHA without submitting", async () => {
    posts = [];
    const r = await run(member("/captcha"), { send: true });
    expect(r.status).toBe("captcha");
    expect(posts).toHaveLength(0);
  });
});
