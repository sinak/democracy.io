import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { RELAY_SIGNATURE_HEADER, RELAY_TIMESTAMP_HEADER, verifyRelayRequest } from '@dio/core';

// The only paths the relay answers. The first three are passed on to Phantom as they are; /letter-status is
// a lookup of our own that returns counts only. Phantom's other pages can hold senders' details: don't add them.
export const ALLOWED_PATHS = new Set(['/retrieve-form-elements', '/fill-out-form', '/fill-out-captcha', '/letter-status']);
export const MAX_BODY_BYTES = 256 * 1024;
const MAX_STATUS_BYTES = 16 * 1024;
const CAMPAIGN_TAG = /^[a-z0-9.-]{1,40}-[0-9a-f]{32}$/;

export interface RelayConfig {
  secret: string;
  potcBaseUrl: string;
  potcDebugKey?: string; // appended server-side so the Worker never holds it
  upstreamTimeoutMs?: number;
  log?: (line: string) => void; // never receives request bodies (they contain personal data)
}

// fetch() wraps network errors: the code (ECONNREFUSED, ENOTFOUND, …) sits on a nested
// cause, sometimes inside an AggregateError when several addresses were tried.
function errorCode(err: unknown, depth = 0): string {
  if (!err || typeof err !== 'object' || depth > 4) return 'UNKNOWN';
  const e = err as { code?: unknown; cause?: unknown; errors?: unknown[] };
  if (typeof e.code === 'string') return e.code;
  if (Array.isArray(e.errors)) {
    for (const inner of e.errors) {
      const code = errorCode(inner, depth + 1);
      if (code !== 'UNKNOWN') return code;
    }
  }
  return errorCode(e.cause, depth + 1);
}

function send(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

function readBody(req: IncomingMessage): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        resolve(null);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function parseStatusObject(text: string): Record<string, unknown> | null {
  try {
    const value = JSON.parse(text);
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    // Both formats have one colon per key. JSON.parse silently merges duplicate keys.
    if ((text.match(/:/g)?.length ?? 0) !== Object.keys(value).length) return null;
    return value;
  } catch {
    return null;
  }
}

async function letterSuccesses(config: RelayConfig, tag: string): Promise<Record<string, number> | null> {
  const upstream = new URL('/successful-fills-by-member/', config.potcBaseUrl);
  upstream.searchParams.set('campaign_tag', tag);
  upstream.searchParams.set('debug_key', config.potcDebugKey ?? '');
  const response = await fetch(upstream, {
    redirect: 'manual',
    signal: AbortSignal.timeout(config.upstreamTimeoutMs ?? 20_000),
  });
  if (response.status !== 200 || !response.body) {
    await response.body?.cancel();
    return null;
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_STATUS_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const counts = parseStatusObject(Buffer.concat(chunks).toString('utf8'));
  if (!counts) return null;
  const successes: Record<string, number> = {};
  for (const [id, count] of Object.entries(counts)) {
    if (!/^[A-Z]\d{6}$/.test(id) || typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0) return null;
    if (count > 0) successes[id] = count;
  }
  return successes;
}

export function createRelayServer(config: RelayConfig): Server {
  const log = config.log ?? (() => {});
  const timeoutMs = config.upstreamTimeoutMs ?? 90_000;

  return createServer(async (req, res) => {
    const started = Date.now();
    const path = new URL(req.url ?? '/', 'http://relay').pathname;

    if (req.method === 'GET' && path === '/health') {
      send(res, 200, { status: 'ok' });
      return;
    }
    if (req.method !== 'POST' || !ALLOWED_PATHS.has(path)) {
      send(res, 404, { error: 'not_found' });
      return;
    }

    const body = await readBody(req);
    if (body === null) {
      send(res, 413, { error: 'body_too_large' });
      return;
    }

    const verdict = await verifyRelayRequest(
      config.secret,
      'POST',
      path,
      body,
      req.headers[RELAY_TIMESTAMP_HEADER] as string | undefined,
      req.headers[RELAY_SIGNATURE_HEADER] as string | undefined,
    );
    if (!verdict.ok) {
      log(`401 ${path} ${verdict.reason}`);
      send(res, 401, { error: 'unauthorized' });
      return;
    }

    function upstreamFailure(code: string) {
      log(`502 ${path} ${code} ${Date.now() - started}ms`);
      send(res, 502, { error: 'upstream_unreachable', code });
    }

    try {
      if (path === '/letter-status') {
        const input = parseStatusObject(body);
        const tag = input?.campaign_tag;
        if (!input || Object.keys(input).length !== 1 || typeof tag !== 'string' || !CAMPAIGN_TAG.test(tag)) {
          log(`400 ${path} invalid_request ${Date.now() - started}ms`);
          return send(res, 400, { error: 'invalid_request' });
        }
        const successes = await letterSuccesses(config, tag);
        if (!successes) return upstreamFailure('INVALID_RESPONSE');
        log(`200 ${path} ${Date.now() - started}ms`);
        return send(res, 200, { successes });
      }

      const upstream = new URL(path, config.potcBaseUrl);
      if (config.potcDebugKey) upstream.searchParams.set('debug_key', config.potcDebugKey);
      const response = await fetch(upstream, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
        signal: AbortSignal.timeout(timeoutMs),
      });
      const text = await response.text();
      res.writeHead(response.status, { 'content-type': response.headers.get('content-type') ?? 'application/json' });
      res.end(text);
      log(`${response.status} ${path} ${Date.now() - started}ms`);
    } catch (err) {
      const code = (err as Error).name === 'TimeoutError' ? 'TIMEOUT' : errorCode(err);
      upstreamFailure(code);
    }
  });
}
