import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { build } from 'esbuild';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { noFormOffice, OWN_SENDER_OFFICES, parseFormElements, signRelayRequest } from '@dio/core';
import { parseMember } from '@dio/form-filler/steps';
import { browserRunner } from '../src/browser.ts';
import { openJournal } from '../src/journal.ts';
import { formEntry, loadMembers } from '../src/members.ts';
import { createQueue, type QueueConfig, type RunLetter } from '../src/queue.ts';
import { createSender } from '../src/sender.ts';
import { failed, fill, gate, letter, listen, ok, post, retrieve, secret, uncertain } from './helpers.ts';

const yaml = `bioguide: X000001
contact_form:
  steps:
    - visit: https://example.senate.gov
    - fill_in:
        - {selector: "#subject", value: $SUBJECT, required: false}
        - {selector: "#message", value: $MESSAGE, options: {max_length: 25}}
    - select:
        - {selector: "#topic", value: $TOPIC, required: true, options: {Science: 42}}
    - fill_in:
        - {selector: "#phone", value: $PHONE, required: true}
    - click_on: {selector: "#send"}
  success:
    body: {contains: Thanks}
`;
const members = new Map(['X000001', 'X000002', 'X000003'].map((id) => [id, parseMember(yaml.replace('X000001', id))]));
let dir: string;
let journalPath: string;
let logs: string[];
let sender: ReturnType<typeof createSender> | undefined;
let runs: string[];
const deliver: RunLetter = async (member, _, control) => {
  runs.push(member.bioguide);
  await control.beforeSubmit();
  return { outcome: 'success' };
};

beforeEach(() => {
  dir = mkdtempSync(join(process.cwd(), '.test-'));
  journalPath = join(dir, 'journal');
  logs = [];
  runs = [];
});
afterEach(async () => {
  if (sender) {
    await sender.shutdown();
    sender.server.close();
    sender = undefined;
  }
  rmSync(dir, { recursive: true, force: true });
});
function start(options: Partial<QueueConfig> = {}) {
  sender = createSender({ secret, journalPath, members, run: deliver, log: (line) => logs.push(line), ...options });
  return listen(sender.server);
}
function journal() {
  return readFileSync(journalPath, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
}

it('rejects other routes, missing, invalid, stale and relay signatures and oversized bodies', async () => {
  const url = await start();
  expect(await (await fetch(url + '/health')).json()).toEqual({ status: 'ok' });
  expect((await fetch(url + fill)).status).toBe(404);
  expect((await post(url, {}, '/fill-out-captcha')).status).toBe(404);
  expect((await fetch(url + fill, { method: 'POST' })).status).toBe(401);
  const bad = await fetch(url + fill, { method: 'POST', headers: {
    'x-dio-timestamp': String(Math.floor(Date.now() / 1000)), 'x-dio-signature': '0'.repeat(64),
  } });
  expect(bad.status).toBe(401);
  expect((await post(url, letter(), fill, secret, Math.floor(Date.now() / 1000) - 310)).status).toBe(401);
  expect((await post(url, letter(), fill, 'relay-secret-012345678901234567890123456789')).status).toBe(401);
  expect((await post(url, 'x'.repeat(256 * 1024 + 1))).status).toBe(413);
  expect(runs).toEqual([]);
});

it('rejects malformed signed requests before looking up a form', async () => {
  const url = await start();
  for (const data of ['{', null, [], {}, { ...letter(), fields: [] }, { ...letter(), fields: { $MESSAGE: 9 } },
    { ...letter(), submission_id: 'no' }, { ...letter(), bio_id: ['X000001'] }, { ...letter(), campaign_tag: 12 }]) {
    expect((await post(url, data)).status).toBe(400);
  }
  for (const bio_ids of ['X000001', ['not-an-id'], [23]]) {
    expect((await post(url, { bio_ids }, retrieve)).status).toBe(400);
  }
  expect(runs).toEqual([]);
});

it('has a usable form for every office routed to the sender', () => {
  const loaded = loadMembers('members');
  for (const id of OWN_SENDER_OFFICES) {
    expect(loaded.has(id), id).toBe(true);
    expect(noFormOffice(id), id).toBeUndefined();
  }
});

it('serves the real member, including only required variables once, and omits absent offices', async () => {
  const url = await start({ members: loadMembers('members') });
  const response = await post(url, { bio_ids: ['M001153', 'X000003'] }, retrieve);
  expect(response.status).toBe(200);
  expect(Object.keys(response.body)).toEqual(['M001153']);
  const actions = response.body.M001153.required_actions;
  expect(actions.map((a: { value: string }) => a.value)).toEqual([
    '$NAME_FIRST', '$NAME_LAST', '$ADDRESS_STREET', '$ADDRESS_CITY', '$ADDRESS_ZIP5',
    '$PHONE', '$EMAIL', '$MESSAGE', '$ADDRESS_STATE_FULL', '$TOPIC',
  ]);
  expect(actions[7]).toEqual({ value: '$MESSAGE', maxlength: null, options_hash: null });
  expect(actions[8].options_hash).toEqual(expect.arrayContaining(['Alaska', 'Wyoming', 'Guam']));
  expect(actions[9].options_hash).toMatchObject({ 'Alaska Native Affairs': 'Alaska Native Affairs', Other: 'Other' });
  expect(Object.values(actions[9].options_hash).every((v) => typeof v === 'string')).toBe(true);
  expect((await post(url, letter())).body).toEqual({ status: 'error', message: 'no_form_definition' });
  expect(runs).toEqual([]);
});

it('preserves limits and state sets, and sends numeric option values as strings', () => {
  const member = parseMember(yaml.replace('    - select:', `    - select:
        - {selector: "#state", value: $ADDRESS_STATE_POSTAL_ABBREV, options: US_STATES, required: true}`));
  const entry = formEntry(member);
  expect(parseFormElements(entry).find((e) => e.value === '$MESSAGE')?.maxLength).toBe(25);
  expect(entry.required_actions).toEqual([
    { value: '$SUBJECT', maxlength: null, options_hash: null },
    { value: '$MESSAGE', maxlength: 25, options_hash: null },
    { value: '$ADDRESS_STATE_POSTAL_ABBREV', maxlength: null, options_hash: 'US_STATES' },
    { value: '$TOPIC', maxlength: null, options_hash: { Science: '42' } },
    { value: '$PHONE', maxlength: null, options_hash: null },
  ]);
});

it('keeps fill_in limits out of choices and preserves a select choice named max_length', () => {
  const member = parseMember(yaml.replace('$PHONE', '$ADDRESS_COUNTY, options: {max_length: 30}')
    .replace('Science: 42', 'max_length: 7'));
  expect(formEntry(member).required_actions.slice(2)).toEqual([
    { value: '$TOPIC', maxlength: null, options_hash: { max_length: '7' } },
    { value: '$ADDRESS_COUNTY', maxlength: null, options_hash: null },
  ]);
});

it('requires a topic unless explicitly optional', async () => {
  const implicit = parseMember(yaml.replace('$TOPIC, required: true', '$TOPIC'));
  const optional = parseMember(yaml.replace('$TOPIC, required: true', '$TOPIC, required: false'));
  expect(formEntry(optional).required_actions.map((a) => a.value)).not.toContain('$TOPIC');
  const url = await start({ members: new Map([['X000001', implicit]]) });
  expect((await post(url, { ...letter(), fields: { $SUBJECT: 'Hello', $MESSAGE: 'Hello', $PHONE: '555' } })).body)
    .toEqual({ status: 'error', message: 'Missing parameters ($TOPIC).' });
});

it.each([
  ['click_on: {selector: "#send"}', 'click_on: [{selector: "#first"}, {selector: "#send"}]'],
  ['    - click_on:', '    - click_on: {selector: "#first"}\n    - click_on:'],
  ['    - click_on:', '    - javascript: "document.forms[0].submit()"\n    - click_on:'],
  ['click_on: {selector: "#send"}', 'javascript: ["a.click()", "b.requestSubmit()"]'],
  ['X000001', 'X000002'], ['https://example.senate.gov', 'http://example.senate.gov'],
  ['https://example.senate.gov', 'https://senate.gov.evil.com'], ['example.senate.gov', 'example.house.gov'],
  ['visit:', 'wait:'], ['click_on', 'find'], ['    - select:', '    - recaptcha: true\n    - select:'], ['Thanks', '""'],
])('rejects unusable files with %s changed to %s', (from, to) => {
  writeFileSync(join(dir, 'X000001.yaml'), yaml.replace(from, to));
  expect(() => loadMembers(dir)).toThrow();
});

it('checks missing fields and limits without starting, and allows a corrected retry', async () => {
  const url = await start();
  const msg = letter();
  const missing = await post(url, { ...msg, fields: { $SUBJECT: 'Hello', $MESSAGE: 'Hello' } });
  expect(missing.body).toEqual({ status: 'error', message: 'Missing parameters ($TOPIC, $PHONE).' });
  expect((await post(url, { ...msg, fields: { ...msg.fields, $MESSAGE: 'a'.repeat(26) } })).body)
    .toEqual({ status: 'error', message: 'over_limit ($MESSAGE)' });
  expect(runs).toEqual([]);
  expect((await post(url, msg)).body).toEqual(ok);
  expect(journal().map((e) => e.state)).toEqual(['not_submitted', 'submitting', 'success']);
});

it('recovers a pending submit, truncates the torn tail, and can append and restart again', async () => {
  const msg = letter();
  const line = JSON.stringify({ id: msg.submission_id, bioguide: 'X000001', state: 'submitting', at: new Date().toISOString() });
  writeFileSync(journalPath, line + '\n{"id":"partial');
  const url = await start();
  expect(readFileSync(journalPath, 'utf8')).toBe(line + '\n');
  expect((await post(url, msg)).body).toEqual(uncertain);
  expect((await post(url, { ...msg, bio_id: 'X000002' })).status).toBe(400);
  expect(runs).toEqual([]);
  const next = letter();
  expect((await post(url, next)).body).toEqual(ok);
  const restarted = openJournal(journalPath);
  expect(restarted.get(next.submission_id)?.state).toBe('success');
  expect(restarted.get(msg.submission_id)?.state).toBe('unconfirmed');
});

it('refuses bad middle lines, unexpected data and conflicting offices even in old entries', () => {
  const entry = { id: crypto.randomUUID(), bioguide: 'X000001', state: 'success', at: '2025-01-01T00:00:00Z' };
  for (const bad of ['{', '', JSON.stringify({ ...entry, extra: 1 }), JSON.stringify({ ...entry, bioguide: 'X000002' })]) {
    writeFileSync(journalPath, [JSON.stringify(entry), bad, JSON.stringify(entry), ''].join('\n'));
    expect(() => openJournal(journalPath)).toThrow();
  }
});

it('drops entries older than 90 days and preserves recent ones', async () => {
  const recent = letter();
  const old = letter();
  const row = (id: string, days: number) => JSON.stringify({
    id, bioguide: 'X000001', state: 'success', at: new Date(Date.now() - days * 86_400_000).toISOString(),
  }) + '\n';
  const kept = row(recent.submission_id, 89);
  writeFileSync(journalPath, row(old.submission_id, 91) + kept);
  const url = await start();
  expect(readFileSync(journalPath, 'utf8')).toBe(kept);
  expect((await post(url, recent)).body).toEqual(ok);
  expect(runs).toEqual([]);
  expect((await post(url, old)).body).toEqual(ok);
  expect(runs).toEqual(['X000001']);
});

function breakJournal() {
  renameSync(journalPath, journalPath + '.saved');
  mkdirSync(journalPath);
}

it('never reaches submit if the journal cannot be written', async () => {
  let clicks = 0;
  const url = await start({ run: async (_, __, control) => {
    await control.beforeSubmit();
    clicks++;
    return { outcome: 'success' };
  } });
  breakJournal();
  expect((await post(url, letter())).body).toEqual(failed);
  expect(clicks).toBe(0);
});

it('retains success in memory if the final write fails', async () => {
  const msg = letter();
  const url = await start({ run: async (...args) => {
    const outcome = await deliver(...args);
    expect(journal()[0].state).toBe('submitting');
    breakJournal();
    return outcome;
  } });
  expect((await post(url, msg)).body).toEqual(ok);
  expect((await post(url, msg)).body).toEqual(ok);
  expect(runs).toEqual(['X000001']);
});

it('logs only the allowed fields even on a throwing step and an unknown path', async () => {
  const msg = letter();
  const url = await start({ run: async (member, fields, control) => {
    control.onStep(member.steps[1]);
    throw new Error('https://example.com/ #secret ' + fields.$MESSAGE);
  } });
  expect((await post(url, msg)).body).toEqual(failed);
  await fetch(url + '/private-tag');
  expect(JSON.parse(logs[0])).toEqual({
    time: expect.any(String), status: 200, path: fill, bioguide: 'X000001',
    outcome: 'not_submitted', index: 1, kind: 'fill_in', duration: expect.any(Number),
  });
  for (const value of [...Object.values(msg.fields), msg.submission_id, msg.campaign_tag, '#secret', 'example.com']) {
    expect(logs.join('')).not.toContain(value);
  }
  expect(journal()).toEqual([{ id: msg.submission_id, bioguide: 'X000001', state: 'not_submitted', at: expect.any(String) }]);
});

it('joins queued and running duplicates, limits total concurrency and serializes each office', async () => {
  const hold = gate();
  const queue = createQueue({ members, journalPath, run: async (member, _, control) => {
    runs.push(member.bioguide);
    await hold.wait;
    await control.beforeSubmit();
    return { outcome: 'success' };
  } });
  const a = letter();
  const b = letter();
  const submit = (msg: ReturnType<typeof letter>) => queue.submit(msg, Date.now());
  const answers = [submit(a), submit(a), submit(b), submit(b), submit(letter('X000002')), submit(letter('X000003'))];
  expect(runs).toEqual(['X000001', 'X000002']);
  expect((await submit({ ...b, bio_id: 'X000002' })).status).toBe(400);
  hold.release();
  for (const result of await Promise.all(answers)) expect(result.body).toEqual(ok);
  expect((await submit(a)).body).toEqual(ok);
  expect(runs.sort()).toEqual(['X000001', 'X000001', 'X000002', 'X000003']);
  expect(journal().filter((e) => e.state === 'submitting')).toHaveLength(4);
});

it('rejects the eleventh waiter, releases waiters at shutdown and finishes the running letter', async () => {
  const hold = gate();
  const queue = createQueue({ members, journalPath, concurrency: 1, run: async (...args) => {
    await hold.wait;
    return deliver(...args);
  } });
  const active = queue.submit(letter(), Date.now());
  const waiting = Array.from({ length: 10 }, () => queue.submit(letter('X000002'), Date.now()));
  expect(await queue.submit(letter(), Date.now())).toMatchObject({ status: 503, body: { error: 'busy' } });
  const stopped = queue.shutdown();
  for (const result of await Promise.all(waiting)) expect(result.status).toBe(503);
  expect((await queue.submit(letter(), Date.now())).status).toBe(503);
  hold.release();
  expect((await active).body).toEqual(ok);
  await stopped;
  expect(runs).toEqual(['X000001']);
});

it('times out waiting before running another letter and reports shutdown on HTTP', async () => {
  const hold = gate();
  const started = gate();
  const url = await start({ waitMs: 100, run: async (...args) => {
    started.release();
    await hold.wait;
    return deliver(...args);
  } });
  const active = post(url, letter());
  await started.wait;
  const timedOut = await post(url, letter());
  const stopped = sender!.shutdown();
  const health = await fetch(url + '/health');
  const refused = await post(url, letter());
  hold.release();
  expect((await active).body).toEqual(ok);
  await stopped;
  expect(timedOut).toEqual({ status: 503, body: { error: 'busy' } });
  expect(health.status).toBe(503);
  expect(refused.status).toBe(503);
  expect(runs).toEqual(['X000001']);
});

it('does not let a late runner begin a submit after the hard timer', async () => {
  let clicked = false;
  const url = await start({ prepareMs: 45, run: async (_, __, control) => {
    await sleep(120);
    await control.beforeSubmit();
    clicked = true;
    return { outcome: 'success' };
  } });
  expect((await post(url, letter())).body).toEqual(failed);
  await sleep(150);
  expect(clicked).toBe(false);
  expect(journal().map((e) => e.state)).toEqual(['not_submitted']);
});

it.each(['throw', 'hang'])('never retries after a submit followed by a %s', async (mode) => {
  const msg = letter();
  const url = await start({ totalMs: 250, run: async (...args) => {
    await deliver(...args);
    if (mode === 'hang') await new Promise(() => {});
    throw new Error('Lost browser.');
  } });
  expect((await post(url, msg)).body).toEqual(uncertain);
  expect((await post(url, msg)).body).toEqual(uncertain);
  expect(runs).toHaveLength(1);
});

it('finishes a letter when the client disconnects and joins a repeated id', async () => {
  const started = gate();
  const hold = gate();
  const url = await start({ run: async (...args) => {
    started.release();
    await hold.wait;
    return deliver(...args);
  } });
  const msg = letter();
  const body = JSON.stringify(msg);
  const headers = await signRelayRequest(secret, 'POST', fill, body);
  const client = new AbortController();
  const first = fetch(url + fill, { method: 'POST', headers, body, signal: client.signal }).catch(() => null);
  await started.wait;
  client.abort();
  await first;
  hold.release();
  expect((await post(url, msg)).body).toEqual(ok);
  expect(runs).toEqual(['X000001']);
  expect(journal().map((e) => e.state)).toEqual(['submitting', 'success']);
});

it('builds from the repo root when push.sh is started elsewhere', () => {
  const deploy = join(dir, 'apps/sender/deploy');
  mkdirSync(join(deploy, 'cloudflared'), { recursive: true });
  for (const file of ['seccomp_profile.json', 'sender.env', 'cloudflared/config.yml', 'cloudflared/credentials.json']) {
    writeFileSync(join(deploy, file), 'fixture');
  }
  const script = join(deploy, 'push.sh');
  writeFileSync(script, readFileSync('deploy/push.sh'));
  // Stop at the build. No remote commands are on PATH.
  symlinkSync('/usr/bin/dirname', join(dir, 'dirname'));
  writeFileSync(join(dir, 'npm'), '#!/bin/sh\npwd\nexit 42\n', { mode: 0o755 });
  const result = spawnSync('/bin/bash', [script, 'example.test'], { cwd: deploy, env: { PATH: dir }, encoding: 'utf8' });
  expect(result.status).toBe(42);
  expect(result.stdout.trim()).toBe(dir);
});

it('accepts a JavaScript submit, refuses a short secret and checks concurrency at startup', () => {
  const folder = join(dir, 'members');
  mkdirSync(folder);
  writeFileSync(join(folder, 'X000001.yaml'), yaml.replace('click_on: {selector: "#send"}', "javascript: 'document.forms[0].submit()'"));
  expect([...loadMembers(folder).keys()]).toEqual(['X000001']);
  expect(() => createSender({ members, journalPath, secret: 'x'.repeat(31), run: deliver })).toThrow();
  expect(() => createSender({ members, journalPath, secret, run: deliver, concurrency: 0 })).toThrow();
});

it('reports busy when the Chromium executable is missing', async () => {
  const runner = browserRunner({ executablePath: join(dir, 'missing') });
  const url = await start({ run: runner.run });
  expect(await post(url, letter())).toEqual({ status: 503, body: { error: 'busy' } });
});

it('reports the failed startup check without printing the secret or member contents', async () => {
  const outfile = join(dir, 'sender.mjs');
  await build({
    entryPoints: ['src/main.ts'], bundle: true, platform: 'node', format: 'esm', external: ['playwright'], outfile,
    banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
  });
  const folder = join(dir, 'members');
  mkdirSync(folder);
  function startupError(env: NodeJS.ProcessEnv) {
    const child = spawnSync(process.execPath, [outfile], {
      env: { MEMBERS_DIR: folder, SENDER_JOURNAL: journalPath, SENDER_SECRET: secret, PORT: '0', ...env },
      encoding: 'utf8', timeout: 3000, killSignal: 'SIGKILL',
    });
    expect(child.status).toBe(1);
    return child.stderr.trim();
  }
  expect(startupError({ SENDER_SECRET: 'too-short' })).toBe('Invalid sender secret.');
  expect(startupError({ SENDER_JOURNAL: '' })).toBe('Missing journal path.');
  expect(startupError({ SENDER_JOURNAL: dir })).toBe('Could not open the sender journal.');
  expect(startupError({ PLAYWRIGHT_BROWSERS_PATH: dir })).toBe('Could not start Chromium and open a blank page.');
  writeFileSync(join(folder, 'X000001.yaml'), 'contact_form: [broken');
  expect(startupError({})).toBe('Invalid member file X000001.yaml.');
});
