import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { signRelayRequest } from '@dio/core';
import { createRelayServer, MAX_BODY_BYTES } from '../src/relay.ts';

// A stand-in for Phantom (POTC): the external service the relay forwards to.
interface Seen {
  path: string;
  query: string;
  body: string;
}
let seen: Seen[] = [];
let potc: Server;
let relay: Server;
let relayUrl: string;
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
    seen.push({ path: url.pathname, query: url.search, body: await readAll(req) });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ status: 'success', echoedPath: url.pathname }));
  });
  const potcUrl = await listen(potc);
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
    expect(seen).toEqual([{ path: '/retrieve-form-elements', query: '?debug_key=dbg', body }]);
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

  it('only allows the three POTC endpoints democracy.io uses', async () => {
    const body = '{}';
    const res = await post('/list-congress-members', body, await signRelayRequest(SECRET, 'POST', '/list-congress-members', body));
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
