import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { signRelayRequest } from '@dio/core';
import { createRelayServer, MAX_BODY_BYTES } from '../src/relay.ts';

// A stand-in for Phantom (POTC): the external service the relay forwards to.
interface Seen {
  method: string | undefined;
  path: string;
  query: string;
  body: string;
}
let seen: Seen[] = [];
let potc: Server;
let relay: Server;
let relayUrl: string;
let potcUrl: string;
let statusReply: (res: ServerResponse) => void;
let logs: string[] = [];
const SECRET = 'relay-test-secret-0123456789abcdef0123';

function listen(server: Server): Promise<string> {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)));
}

function readAll(req: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (c) => (data += c));
    req.on('end', () => resolve(data));
  });
}

beforeAll(async () => {
  potc = createServer(async (req, res) => {
    const url = new URL(req.url!, 'http://potc');
    seen.push({ method: req.method, path: url.pathname, query: url.search, body: await readAll(req) });
    if (url.pathname === '/successful-fills-by-member/') return statusReply(res);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ status: 'success', echoedPath: url.pathname }));
  });
  potcUrl = await listen(potc);
  relay = createRelayServer({ secret: SECRET, potcBaseUrl: potcUrl, potcDebugKey: 'dbg', log: (l) => logs.push(l) });
  relayUrl = await listen(relay);
});

afterAll(() => {
  relay.close();
  potc.close();
});

beforeEach(() => {
  seen = [];
  logs = [];
  statusReply = (res) => res.end('{}');
});

async function post(path: string, body: string, headers: Record<string, string> = {}) {
  return fetch(relayUrl + path, { method: 'POST', body, headers: { 'content-type': 'application/json', ...headers } });
}

describe('POTC relay', () => {
  it('forwards a signed request to POTC with the same path and body, adding the debug key', async () => {
    const body = JSON.stringify({ bio_ids: ['S001150'] });
    const res = await post('/retrieve-form-elements', body, await signRelayRequest(SECRET, 'POST', '/retrieve-form-elements', body));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'success', echoedPath: '/retrieve-form-elements' });
    expect(seen).toEqual([{ method: 'POST', path: '/retrieve-form-elements', query: '?debug_key=dbg', body }]);
  });

  it('refuses unsigned requests and never contacts POTC', async () => {
    const res = await post('/fill-out-form', '{"bio_id":"S001150"}');
    expect(res.status).toBe(401);
    expect(seen).toHaveLength(0);
  });

  it('refuses a request whose body was changed after signing', async () => {
    const headers = await signRelayRequest(SECRET, 'POST', '/fill-out-form', '{"bio_id":"S001150"}');
    const res = await post('/fill-out-form', '{"bio_id":"M000133"}', headers);
    expect(res.status).toBe(401);
    expect(seen).toHaveLength(0);
  });

  it.each([
    '/list-congress-members',
    '/recent-statuses-detailed',
    '/job-details',
    '/list-jobs',
    '/perform-job',
    '/successful-fills-by-member',
    '/successful-fills-by-member/',
  ])('refuses direct access to %s', async (path) => {
    const body = '{}';
    const res = await post(path, body, await signRelayRequest(SECRET, 'POST', path, body));
    expect(res.status).toBe(404);
    expect(seen).toHaveLength(0);
  });

  it('rejects oversized bodies', async () => {
    const big = 'x'.repeat(MAX_BODY_BYTES + 1);
    const res = await post('/fill-out-form', big, await signRelayRequest(SECRET, 'POST', '/fill-out-form', big)).catch(() => null);
    // Node may reset the socket once the limit is hit; either way POTC is never called.
    if (res) expect(res.status).toBe(413);
    expect(seen).toHaveLength(0);
  });

  it('returns 502 with an error code when POTC is unreachable', async () => {
    // A port that was just closed, so connecting to it is refused.
    const probe = createServer();
    const closedUrl = await listen(probe);
    await new Promise((r) => probe.close(r));
    const down = createRelayServer({ secret: SECRET, potcBaseUrl: closedUrl, log: (l) => logs.push(l) });
    const downUrl = await listen(down);
    const body = '{}';
    const res = await fetch(downUrl + '/fill-out-form', {
      method: 'POST',
      body,
      headers: await signRelayRequest(SECRET, 'POST', '/fill-out-form', body),
    });
    down.close();
    expect(res.status).toBe(502);
    expect(await res.json()).toMatchObject({ error: 'upstream_unreachable', code: 'ECONNREFUSED' });
  });

  it('never writes request bodies to its log', async () => {
    const body = JSON.stringify({ fields: { $EMAIL: 'person@example.com', $MESSAGE: 'private text' } });
    await post('/fill-out-form', body, await signRelayRequest(SECRET, 'POST', '/fill-out-form', body));
    expect(logs.join('\n')).not.toMatch(/person@example\.com|private text/);
  });

  it('answers health checks without a signature', async () => {
    const res = await fetch(relayUrl + '/health');
    expect(res.status).toBe(200);
  });
});

describe('POST /letter-status', () => {
  const path = '/letter-status';
  const suffix = '0123456789abcdef0123456789abcdef';
  const tag = `example.test-${suffix}`;
  const body = JSON.stringify({ campaign_tag: tag });

  async function status(input = body, base = relayUrl) {
    return fetch(base + path, { method: 'POST', body: input, headers: await signRelayRequest(SECRET, 'POST', path, input) });
  }

  it('looks up only the signed tag and returns offices with successes', async () => {
    statusReply = (res) => res.end('{"B000944":1,"A123456":0,"Z999999":3}');
    const headers = await signRelayRequest(SECRET, 'POST', path, body);
    const res = await post(path + '?debug_key=other&campaign_tag=other', body, headers);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ successes: { B000944: 1, Z999999: 3 } });
    expect(seen).toEqual([
      { method: 'GET', path: '/successful-fills-by-member/', query: `?campaign_tag=${tag}&debug_key=dbg`, body: '' },
    ]);
    expect(logs).toEqual([expect.stringMatching(/^200 \/letter-status \d+ms$/)]);
  });

  it('always includes the debug_key parameter in a status lookup, and returns an empty map for no successes', async () => {
    const noKey = createRelayServer({ secret: SECRET, potcBaseUrl: potcUrl });
    try {
      const base = await listen(noKey);
      const res = await status(body, base);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ successes: {} });
      for (const form of ['/retrieve-form-elements', '/fill-out-form', '/fill-out-captcha']) {
        await fetch(base + form, { method: 'POST', body: '{}', headers: await signRelayRequest(SECRET, 'POST', form, '{}') });
      }
      expect(seen.slice(1)).toEqual([
        { method: 'POST', path: '/retrieve-form-elements', query: '', body: '{}' },
        { method: 'POST', path: '/fill-out-form', query: '', body: '{}' },
        { method: 'POST', path: '/fill-out-captcha', query: '', body: '{}' },
      ]);
      expect(seen[0].query).toBe(`?campaign_tag=${tag}&debug_key=`);
    } finally {
      noKey.close();
    }
  });

  it('checks the signature before parsing', async () => {
    expect((await post(path, '{')).status).toBe(401);
    const headers = await signRelayRequest(SECRET, 'POST', path, '{}');
    expect((await post(path, body, headers)).status).toBe(401);
    expect(seen).toHaveLength(0);
  });

  it('refuses GET', async () => {
    expect((await fetch(relayUrl + path)).status).toBe(404);
    expect(seen).toHaveLength(0);
  });

  it.each([
    '{', 'null', '[]', `[${body}]`, '{}', JSON.stringify(tag),
    `{"campaign_tag":"invalid","campaign_tag":"${tag}"}`,
    JSON.stringify({ campaign_tag: tag, debug_key: 'other' }),
    ...[
      null, 1, [tag], '', tag.slice(0, -1), tag + '0', `x-${suffix.toUpperCase()}`, 'A' + tag,
      `-${suffix}`, `${'a'.repeat(41)}-${suffix}`, 'x&' + tag, '#' + tag, '%26' + tag, tag + '\n',
    ].map((campaign_tag) => JSON.stringify({ campaign_tag })),
  ])('rejects invalid input %s', async (input) => {
    const res = await status(input);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'invalid_request' });
    expect(seen).toHaveLength(0);
    expect(logs).toEqual([expect.stringMatching(/^400 \/letter-status invalid_request \d+ms$/)]);
  });

  async function expectFailure(code = 'INVALID_RESPONSE', base = relayUrl) {
    const res = await status(body, base);
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: 'upstream_unreachable', code });
    expect(seen).toHaveLength(1);
    expect(logs).toEqual([expect.stringMatching(/^502 \/letter-status [A-Z_]+ \d+ms$/)]);
  }

  it.each([
    '<html>unexpected</html>', 'null', '[]', '42', '{"error":"unexpected"}',
    '{"B000944":1,"bad":0}', '{"b000944":1}', '{"B000944":"1"}', '{"B000944":null}',
    '{"B000944":-1}', '{"B000944":1.5}', '{"B000944":9007199254740992}',
    '{"B000944":-1,"B000944":1}',
  ])('rejects unexpected Phantom output %s', async (output) => {
    statusReply = (res) => res.end(output);
    await expectFailure();
  });

  it('discards upstream errors', async () => {
    statusReply = (res) => res.writeHead(500).end('{"B000944":1}');
    await expectFailure();
  });

  it('does not follow redirects', async () => {
    statusReply = (res) => res.writeHead(302, { location: '/list-jobs' }).end('{}');
    await expectFailure();
  });

  it('stops reading an oversized chunked response before EOF', async () => {
    statusReply = (res) => {
      res.write('{}');
      res.write(' '.repeat(128 * 1024));
    };
    await expectFailure();
  });

  it('times out while reading a slow response', async () => {
    statusReply = (res) => res.write('{');
    const short = createRelayServer({ secret: SECRET, potcBaseUrl: potcUrl, upstreamTimeoutMs: 250, log: (l) => logs.push(l) });
    try {
      await expectFailure('TIMEOUT', await listen(short));
    } finally {
      short.close();
    }
  });
});
