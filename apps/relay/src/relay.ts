import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { RELAY_SIGNATURE_HEADER, RELAY_TIMESTAMP_HEADER, verifyRelayRequest } from '@dio/core';

// Only these POTC endpoints can be reached through the relay.
export const ALLOWED_PATHS = new Set(['/retrieve-form-elements', '/fill-out-form', '/fill-out-captcha']);
export const MAX_BODY_BYTES = 256 * 1024;

export interface RelayConfig {
  secret: string;
  potcBaseUrl: string; // e.g. http://52.1.30.228:8293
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

    const upstream = new URL(path, config.potcBaseUrl);
    if (config.potcDebugKey) upstream.searchParams.set('debug_key', config.potcDebugKey);

    try {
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
      log(`502 ${path} ${code} ${Date.now() - started}ms`);
      send(res, 502, { error: 'upstream_unreachable', code });
    }
  });
}
