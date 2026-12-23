import { createServer, type IncomingMessage } from 'node:http';
import { RELAY_SIGNATURE_HEADER, RELAY_TIMESTAMP_HEADER, verifyRelayRequest } from '@dio/core';
import { BIOGUIDE, type Step } from '@dio/form-filler/steps';
import { UUID } from './journal.ts';
import { formEntry } from './members.ts';
import { createQueue, invalid, type Letter, type QueueConfig } from './queue.ts';
import { StartupError } from './startup.ts';

function readBody(req: IncomingMessage): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > 256 * 1024) resolve(null);
      else chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function isOffice(id: unknown): id is string {
  return typeof id === 'string' && BIOGUIDE.test(id);
}

function isLetter(value: Partial<Letter>): value is Letter {
  const { bio_id, fields, submission_id, campaign_tag } = value;
  return isOffice(bio_id) && typeof submission_id === 'string' && UUID.test(submission_id) &&
    typeof campaign_tag === 'string' && !!fields && typeof fields === 'object' && !Array.isArray(fields) &&
    Object.values(fields).every((v) => typeof v === 'string');
}

interface SenderConfig extends QueueConfig {
  secret: string;
  log?: (line: string) => void;
}

export function createSender(config: SenderConfig) {
  if (config.secret.length < 32) throw new StartupError('Invalid sender secret.');
  const queue = createQueue(config);
  const server = createServer(async (req, res) => {
    const start = Date.now();
    const path = req.url?.split('?')[0];
    const health = req.method === 'GET' && path === '/health';
    const post = req.method === 'POST' && (path === '/fill-out-form' || path === '/retrieve-form-elements');
    let bioguide: string | undefined;
    function send(status: number, body: unknown, outcome: string, step?: Step) {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
      config.log?.(JSON.stringify({
        time: new Date().toISOString(), path: post || health ? path : null, status, bioguide: bioguide ?? null, outcome,
        index: step?.index ?? null, kind: step?.kind ?? null, duration: Date.now() - start,
      }));
    }
    if (!health && !post) return send(404, { error: 'not_found' }, 'not_found');
    if (queue.stopping()) return send(503, { error: 'busy' }, 'busy');
    if (health) return send(200, { status: 'ok' }, 'ok');

    const timer = setTimeout(() => {
      res.setHeader('connection', 'close');
      send(503, { error: 'busy' }, 'busy');
    }, config.waitMs ?? 25_000);
    try {
      const raw = await readBody(req);
      if (res.writableEnded) return;
      if (raw === null) return send(413, { error: 'body_too_large' }, 'body_too_large');
      const sig = req.headers[RELAY_SIGNATURE_HEADER];
      const ts = req.headers[RELAY_TIMESTAMP_HEADER];
      const verdict = await verifyRelayRequest(config.secret, 'POST', path!, raw,
        typeof ts === 'string' ? ts : undefined, typeof sig === 'string' ? sig : undefined);
      if (res.writableEnded) return;
      clearTimeout(timer);
      if (!verdict.ok) return send(401, { error: 'unauthorized' }, 'unauthorized');
      const data = JSON.parse(raw);
      if (!data || typeof data !== 'object' || Array.isArray(data)) return send(400, invalid.body, invalid.outcome);
      if (path === '/retrieve-form-elements') {
        const ids: unknown = data.bio_ids;
        if (!Array.isArray(ids) || !ids.every(isOffice)) return send(400, invalid.body, invalid.outcome);
        const forms: Record<string, ReturnType<typeof formEntry>> = {};
        for (const id of ids) {
          const member = config.members.get(id);
          if (member) forms[id] = formEntry(member);
        }
        return send(200, forms, 'ok');
      }
      if (!isLetter(data)) return send(400, invalid.body, invalid.outcome);
      bioguide = data.bio_id;
      data.submission_id = data.submission_id.toLowerCase();
      const answer = await queue.submit(data, start);
      send(answer.status, answer.body, answer.outcome, answer.step);
    } catch {
      if (!res.writableEnded) send(400, invalid.body, invalid.outcome);
    } finally {
      clearTimeout(timer);
    }
  });
  return { server, shutdown: queue.shutdown };
}
