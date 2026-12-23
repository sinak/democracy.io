import { fork, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { build } from 'esbuild';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { chromium } from 'playwright';
import { fillForm } from '@dio/form-filler';
import { parseMember } from '@dio/form-filler/steps';
import { browserRunner } from '../src/browser.ts';
import { createSender } from '../src/sender.ts';
import { failed, gate, letter, listen, ok, post, secret, uncertain } from './helpers.ts';

const form = `<!doctype html><title>Contact</title>
<form method="post" action="/submit">
  <select id="prefix" name="prefix"><option value="">Choose</option><option value="MR">Mr.</option></select>
  <input name="subject" id="subject">
  <textarea id="message" name="message"></textarea>
  <button id="go" type="submit">Send</button>
</form>`;
const click = 'click_on: {selector: "#go"}';
const js = 'javascript: \'document.querySelector("form").requestSubmit()\'';
const captcha = '<div hidden class="g-recaptcha"></div>';
const launch = {
  executablePath: process.env.FORM_CHECK_CHROMIUM || undefined,
  chromiumSandbox: process.env.FORM_CHECK_SANDBOX !== '0',
};
let site: Server;
let other: Server;
let base: string;
let offsite: string;
let allowHosts: string[];
let posts: URLSearchParams[];
let visits: number;
let offsiteVisits: number;
let page: string;
let response: string;
let status: number;
let delay: number;
let redirect: boolean;
let hang: boolean;
let closeConnection: boolean;
let received: ReturnType<typeof gate>;
let dir: string;
let path: string;
let sender: ReturnType<typeof createSender> | undefined;
let browser: ReturnType<typeof browserRunner>;
let shots: ReturnType<typeof browserRunner>;
let artifacts: string;
let root: string;

function yaml(action = click) {
  return `bioguide: X000001
contact_form:
  steps:
    - visit: "${base}/form"
    - fill_in:
        - {selector: "#subject", value: $SUBJECT}
        - {selector: "#message", value: $MESSAGE, options: {max_length: 100}}
    - select:
        - {selector: "#prefix", value: $NAME_PREFIX, required: false}
    - ${action}
  success:
    body: {contains: Thank you}
`;
}

beforeAll(async () => {
  root = mkdtempSync(join(process.cwd(), '.browser-'));
  artifacts = join(root, 'artifacts');
  other = createServer((req, res) => {
    if (req.url === '/analytics') return res.writeHead(500).end();
    if (req.method === 'POST') posts.push(new URLSearchParams());
    offsiteVisits++;
    res.writeHead(200, { 'content-type': 'text/html' }).end(form);
  });
  offsite = await listen(other);
  site = createServer(async (req, res) => {
    if (req.method === 'POST') {
      let body = '';
      for await (const chunk of req) body += chunk;
      posts.push(new URLSearchParams(body));
      received.release();
      if (req.url === '/drop') {
        await sleep(400);
        return res.destroy();
      }
      if (hang) return;
      res.writeHead(status, { 'content-type': 'text/html' }).end(response);
      return;
    }
    // Chromium can retry a POST on a reused socket if it closes before the reply.
    if (closeConnection) res.setHeader('connection', 'close');
    if (req.url === '/stall') return;
    if (req.url === '/poll') return res.writeHead(204).end();
    if (req.url === '/wall') return res.writeHead(429).end('Stop');
    if (req.url !== '/form') return res.writeHead(404).end();
    visits++;
    if (redirect) return res.writeHead(302, { location: offsite }).end();
    if (delay) await sleep(delay);
    res.writeHead(200, { 'content-type': 'text/html' }).end(page);
  });
  base = await listen(site);
  allowHosts = [new URL(base).host];
  browser = browserRunner({ ...launch, allowHosts, timeoutMs: 1500 });
  shots = browserRunner({ ...launch, allowHosts, artifactsDir: artifacts });
});
beforeEach(() => {
  dir = mkdtempSync(join(root, 'run-'));
  path = join(dir, 'journal');
  posts = [];
  visits = offsiteVisits = delay = 0;
  redirect = hang = closeConnection = false;
  received = gate();
  page = form;
  status = 200;
  response = '<h2>Thank you</h2>';
});
afterEach(async () => {
  if (sender) {
    await sender.shutdown();
    sender.server.close();
    sender = undefined;
  }
  site.closeAllConnections();
});
afterAll(async () => {
  await browser.close();
  await shots.close();
  site.close();
  other.close();
  rmSync(root, { recursive: true, force: true });
});

async function start(text = yaml(), options: { prepareMs?: number; totalMs?: number; screenshots?: boolean } = {}) {
  const member = parseMember(text);
  sender = createSender({
    secret, journalPath: path, members: new Map([[member.bioguide, member]]),
    run: options.screenshots ? shots.run : browser.run, prepareMs: options.prepareMs ?? 6000, totalMs: options.totalMs ?? 9000,
  });
  return listen(sender.server);
}

it('joins two signed calls, skips Mx. and sends the complete letter once', async () => {
  const url = await start();
  const msg = letter();
  msg.fields.$MESSAGE = 'Line one\r\nLine two';
  const answers = await Promise.all([post(url, msg), post(url, msg)]);
  for (const answer of answers) expect(answer).toEqual({ status: 200, body: ok });
  expect(posts).toHaveLength(1);
  expect(Object.fromEntries(posts[0])).toEqual({ prefix: '', message: 'Line one\r\nLine two', subject: 'A private subject' });
  expect(visits).toBe(1);
}, 12_000);

it('rejects unknown, incomplete and overlong letters before any visit', async () => {
  const url = await start();
  const msg = letter();
  expect((await post(url, letter('X000002'))).body).toEqual({ status: 'error', message: 'no_form_definition' });
  expect((await post(url, { ...msg, fields: {} })).body).toEqual({ status: 'error', message: 'Missing parameters ($SUBJECT, $MESSAGE).' });
  msg.fields.$MESSAGE = 'a'.repeat(101);
  expect((await post(url, msg)).body).toEqual({ status: 'error', message: 'over_limit ($MESSAGE)' });
  expect(visits).toBe(0);
  expect(posts).toHaveLength(0);
});

it.each(['already visible', 'hidden', 'HTTP 500', 'CAPTCHA', 'never confirms'])('treats %s as unconfirmed and never resends', async (reason) => {
  if (reason === 'already visible') page += '<p>Thank you</p>';
  if (reason === 'hidden') response = '<main>Sent</main><div hidden>Thank you</div>';
  if (reason === 'HTTP 500') status = 500;
  if (reason === 'CAPTCHA') response += captcha;
  if (reason === 'never confirms') hang = true;
  const url = await start(yaml(), { totalMs: hang ? 2200 : 9000 });
  const msg = letter();
  expect((await post(url, msg)).body).toEqual(uncertain);
  expect((await post(url, msg)).body).toEqual(uncertain);
  expect(posts).toHaveLength(1);
}, 12_000);

it('treats a throwing javascript submit as uncertain even without a response', async () => {
  const url = await start(yaml("javascript: 'document.querySelector(\"#missing\").click()'"));
  expect((await post(url, letter())).body).toEqual(uncertain);
  expect(posts).toHaveLength(0);
});

it('submits through JavaScript and confirms the new document', async () => {
  const url = await start(yaml('wait: 0.7\n    - ' + js));
  expect((await post(url, letter())).body).toEqual(ok);
  expect(posts).toHaveLength(1);
  expect(posts[0].get('message')).toBe('My private message');
});

it('confirms delivery while an image stalls and the success page keeps polling', async () => {
  response += `<img src="/stall"><script>setInterval(() => fetch('/poll'), 100)</script>`;
  const url = await start(yaml(), { totalMs: 6000 });
  expect((await post(url, letter())).body).toEqual(ok);
  expect(posts).toHaveLength(1);
}, 9000);

it.each([200, 500])('checks a delayed fetch confirmation after click_on (HTTP %i)', async (code) => {
  status = code;
  page += `<script>
    document.querySelector('form').onsubmit = async (event) => {
      event.preventDefault();
      const body = new URLSearchParams(new FormData(event.target));
      const result = await fetch('/submit', { method: 'POST', body });
      const html = await result.text();
      setTimeout(() => { document.body.innerHTML = html; }, 1200);
    };
  </script>`;
  const url = await start();
  expect((await post(url, letter())).body).toEqual(code === 200 ? ok : uncertain);
  expect(posts).toHaveLength(1);
}, 12_000);

it('confirms delivery when another site\'s analytics request fails', async () => {
  response += `<script>fetch('${offsite}/analytics', { method: 'POST', mode: 'no-cors' })</script>`;
  const url = await start();
  expect((await post(url, letter())).body).toEqual(ok);
  expect(posts).toHaveLength(1);
}, 12_000);

// Murkowski's page always says "Thank you for sharing your views". Only the confirmation element is proof.
it.each([
  ['a new confirmation element', '', '<div id="done">Thank you</div>', ok],
  ['a confirmation element that was already there', '<div id="done">Thank you</div>', '<div id="done">Thank you</div>', uncertain],
  ['a confirmation element without the text', '', '<p>Thank you for writing</p><div id="done">Please try again</div>', uncertain],
  ['a rejected form', '', '<p>Thank you for writing</p>', uncertain],
])('with the success text on the form page, checks %s', async (_, before, after, expected) => {
  page += '<p>Thank you for writing</p>' + before;
  response = after;
  const url = await start(yaml(click + '\n    - find: [{selector: "#done", options: {wait: 1}}]'));
  expect((await post(url, letter())).body).toEqual(expected);
  expect(posts).toHaveLength(1);
}, 12_000);

it('stops a dry run before JavaScript and keeps the CLI length rule', async () => {
  const instance = await chromium.launch(launch);
  try {
    const member = parseMember(yaml(js).replace('max_length: 100', 'max_length: 5'));
    const fields = { ...letter().fields, $NAME_PREFIX: 'MR' };
    const dry = await fillForm(instance, member, fields, { allowHosts });
    expect(dry.report.status).toBe('dry_run_ok');
    expect(dry.report.sent).toBe(false);
    expect(posts).toHaveLength(0);
    const sent = await fillForm(instance, member, fields, { allowHosts, send: true });
    expect(sent.report.status).toBe('delivered');
    expect(posts).toHaveLength(1);
    expect(posts[0].get('message')).toBe('My pr');
  } finally {
    await instance.close();
  }
}, 12_000);

it.each([click, js])('stops before %s with a hidden CAPTCHA', async (action) => {
  page += captcha;
  const url = await start(yaml(action));
  expect((await post(url, letter())).body).toEqual({ status: 'error', message: 'captcha_required' });
  expect(posts).toHaveLength(0);
});

it('stops at a YAML recaptcha step', async () => {
  const url = await start(yaml('recaptcha: true\n    - ' + click));
  expect((await post(url, letter())).body).toEqual({ status: 'error', message: 'captcha_required' });
  expect(posts).toHaveLength(0);
});

it.each(['title', 'second document'])('checks for bot walls by %s', async (reason) => {
  if (reason === 'title') page = form.replace('Contact', 'Just a moment');
  const url = await start(reason === 'title' ? yaml() : yaml("javascript: 'location.href = \"/wall\"'\n    - wait: 0.4\n    - " + click));
  expect((await post(url, letter())).body).toEqual({ status: 'error', message: 'bot_wall' });
  expect(posts).toHaveLength(0);
});

it.each(['redirect', 'link'])('stops off-list navigation by %s', async (reason) => {
  redirect = reason === 'redirect';
  if (!redirect) page += `<a href="${offsite}" id="link">More</a>`;
  const url = await start(redirect ? yaml() : yaml('click_on: {selector: "#link"}'));
  expect((await post(url, letter())).body).toEqual(redirect ? failed : uncertain);
  if (!redirect) expect(offsiteVisits).toBe(0);
  expect(posts).toHaveLength(0);
});

it.each([click, js])('rejects a second submit after %s before visiting', async (action) => {
  const url = await start(yaml(action + '\n    - ' + js));
  expect((await post(url, letter())).body).toEqual(failed);
  expect(visits).toBe(0);
  expect(posts).toHaveLength(0);
});

it.each(['_self', 'child', '_blank'])('blocks a field handler posting to %s before submit', async (target) => {
  page = form.replace('<form', `<form target="${target}"`).replace('<textarea', '<textarea oninput="this.form.submit()"') +
    '<iframe name="child"></iframe>';
  const url = await start(yaml('wait: 0.5\n    - ' + click));
  const msg = letter();
  expect((await post(url, msg)).body).toEqual(failed);
  expect(posts).toHaveLength(0);
  page = form;
  expect((await post(url, msg)).body).toEqual(ok);
  expect(posts).toHaveLength(1);
}, 12_000);

it('allows a validation POST before submit', async () => {
  page += `<script>document.querySelector('textarea').oninput = () => fetch('/validate', {method: 'POST'})</script>`;
  const url = await start(yaml('wait: 0.5\n    - ' + click));
  expect((await post(url, letter())).body).toEqual(ok);
  expect(posts).toHaveLength(2);
});

it.each([
  "fetch('/drop', { method: 'POST' }).catch(() => {})",
  "const xhr = new XMLHttpRequest(); xhr.open('POST', '/drop'); xhr.send()",
  "event.target.target = 'child'; event.target.action = '/drop'; event.target.submit()",
])('rejects success text when the submit loses its connection (case %#)', async (submit) => {
  closeConnection = true;
  page += `<iframe name="child"></iframe><script>
    document.querySelector('form').onsubmit = (event) => {
      event.preventDefault();
      document.body.append('Thank you');
      ${submit};
    };
  </script>`;
  const url = await start();
  expect((await post(url, letter())).body).toEqual(uncertain);
  expect(posts).toHaveLength(1);
});

it('ignores a background fetch cancelled by the confirmation page', async () => {
  page += `<script>
    document.querySelector('form').onsubmit = (event) => {
      event.preventDefault();
      const controller = new AbortController();
      fetch('/submit', {method: 'POST', signal: controller.signal}).catch(() => {});
      setTimeout(() => { controller.abort(); document.body.append('Thank you'); }, 300);
    };
  </script>`;
  hang = true;
  const url = await start();
  expect((await post(url, letter())).body).toEqual(ok);
  expect(posts).toHaveLength(1);
});

it('allows an off-list subframe', async () => {
  page += `<iframe src="${offsite}"></iframe>`;
  const url = await start();
  expect((await post(url, letter())).body).toEqual(ok);
  expect(offsiteVisits).toBeGreaterThan(0);
  expect(posts).toHaveLength(1);
});

it('rejects a shorter DOM limit, then detects script truncation on readback', async () => {
  const url = await start();
  page = form.replace('<textarea', '<textarea maxlength="5"');
  expect((await post(url, letter())).body).toEqual({ status: 'error', message: 'over_limit ($MESSAGE)' });
  page = form.replace('<textarea', '<textarea oninput="this.value=this.value.slice(0,2)"');
  expect((await post(url, letter())).body).toEqual(failed);
  expect(posts).toHaveLength(0);
});

it('returns a retryable error for a stale selector and succeeds with the same id after repair', async () => {
  const url = await start();
  page = form.replace('id="message"', 'id="changed"');
  const msg = letter();
  expect((await post(url, msg)).body).toEqual(failed);
  expect(posts).toHaveLength(0);
  page = form;
  expect((await post(url, msg)).body).toEqual(ok);
  expect(posts).toHaveLength(1);
});

it('fails when a required option is absent', async () => {
  const url = await start(yaml().replace('required: false', 'required: true'), { prepareMs: 1500 });
  expect((await post(url, letter())).body).toEqual(failed);
  expect(posts).toHaveLength(0);
});

it('stops when a frame is missing', async () => {
  const url = await start(yaml().replace('selector: "#message"', 'within_frame: "#absent", selector: "#message"'), { prepareMs: 1400 });
  expect((await post(url, letter())).body).toEqual(failed);
  expect(posts).toHaveLength(0);
});

it('does not submit after the prepare deadline even if the page becomes ready', async () => {
  delay = 1400;
  const url = await start(yaml(), { prepareMs: 850 });
  expect((await post(url, letter())).body).toEqual(failed);
  expect(visits).toBe(1);
  await sleep(1600);
  expect(posts).toHaveLength(0);
});

it('does not click if the journal becomes unwritable', async () => {
  const url = await start();
  renameSync(path, path + '.saved');
  mkdirSync(path);
  expect((await post(url, letter())).body).toEqual(failed);
  expect(visits).toBe(1);
  expect(posts).toHaveLength(0);
});

it('saves only screenshots, only with the flag and a TEST subject', async () => {
  const msg = letter();
  msg.fields.$SUBJECT = 'TEST - please ignore this message';
  const disabled = await start();
  expect((await post(disabled, msg)).body).toEqual(ok);
  expect(existsSync(artifacts)).toBe(false);
  await sender!.shutdown();
  sender!.server.close();
  const url = await start(yaml(), { screenshots: true });
  for (const subject of ['Test scores in Alaska', 'test - please ignore', ' TEST - please ignore']) {
    const real = letter();
    real.fields.$SUBJECT = subject;
    expect((await post(url, real)).body).toEqual(ok);
    expect(existsSync(artifacts)).toBe(false);
  }
  expect((await post(url, { ...msg, submission_id: crypto.randomUUID() })).body).toEqual(ok);
  expect(readdirSync(join(artifacts, 'X000001')).sort()).toEqual(['after-submit.jpg', 'filled.jpg']);
  expect(posts).toHaveLength(5);
}, 20_000);

it('recovers after SIGKILL between the POST and the reply without a second POST', async () => {
  const members = join(dir, 'members');
  mkdirSync(members);
  writeFileSync(join(members, 'X000001.yaml'), yaml());
  const outfile = join(dir, 'child.cjs');
  await build({ entryPoints: ['test/child.ts'], bundle: true, platform: 'node', external: ['playwright'], outfile });
  let child: ChildProcess | undefined;
  async function boot() {
    child = fork(outfile, [members, path, allowHosts[0]], { execArgv: [] });
    const [url] = await once(child, 'message');
    return url as string;
  }
  try {
    hang = true;
    const msg = letter();
    const url = await boot();
    const request = post(url, msg).catch(() => null);
    await received.wait;
    const exit = once(child!, 'exit');
    child!.kill('SIGKILL');
    expect((await exit)[1]).toBe('SIGKILL');
    expect(await request).toBeNull();
    expect(posts).toHaveLength(1);
    hang = false;
    expect((await post(await boot(), msg)).body).toEqual(uncertain);
    expect(posts).toHaveLength(1);
    expect(visits).toBe(1);
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) {
      const exit = once(child, 'exit');
      child.kill();
      await exit;
    }
  }
}, 20_000);
