// /api/diag: the browser's Sentry reports come here and the Worker passes them
// on, so Sentry sees a Cloudflare address instead of the visitor's and content
// blockers don't drop them. The DSN is public, so anyone could post here: the
// envelope is taken apart, only one error event for our own project is kept,
// it is cleaned again with sanitizeEvent, and a fresh envelope is sent. Nothing
// from the visitor's request but that event goes along.
import type { Event } from "@sentry/browser";
import { sanitizeEvent } from "./error-privacy";

export const MAX_ENVELOPE_BYTES = 256 * 1024;
const MAX_ITEMS = 10;
const UPSTREAM_TIMEOUT_MS = 10_000;

interface Dsn {
  host: string;
  projectId: string;
  publicKey: string;
}

export function parseDsn(dsn: string | undefined): Dsn | null {
  if (!dsn) return null;
  try {
    const u = new URL(dsn);
    const projectId = u.pathname.replace(/^\/+|\/+$/g, "");
    if (u.protocol !== "https:" || !u.username || !/^\d+$/.test(projectId)) return null;
    return { host: u.host, projectId, publicKey: u.username };
  } catch {
    return null;
  }
}

/** Reads a request body, giving up (null) as soon as it passes `max` bytes, whatever Content-Length says. */
export async function readLimited(body: ReadableStream<Uint8Array> | null, max: number): Promise<Uint8Array | null> {
  if (!body) return new Uint8Array();
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}

type Parsed = { ok: true; event: Event; eventId?: string; sdk?: { name?: string; version?: string } } | { ok: false; status: number };

/**
 * Takes an envelope apart (https://develop.sentry.dev/sdk/data-model/envelopes/):
 * a header line naming our DSN, then items, each a header line and a payload
 * (of `length` bytes, or up to the next newline). Returns its one error event,
 * cleaned, or the status to answer with.
 */
export function parseEnvelope(bytes: Uint8Array, ourDsn: string | undefined): Parsed {
  const ours = parseDsn(ourDsn);
  if (!ours) return { ok: false, status: 404 };
  const decoder = new TextDecoder();
  let pos = 0;
  const line = (): string | null => {
    if (pos >= bytes.length) return null;
    let end = bytes.indexOf(10, pos);
    if (end === -1) end = bytes.length;
    const s = decoder.decode(bytes.subarray(pos, end));
    pos = end + 1;
    return s;
  };
  let header: { dsn?: unknown; event_id?: unknown; sdk?: { name?: unknown; version?: unknown } };
  try {
    header = JSON.parse(line() ?? "");
  } catch {
    return { ok: false, status: 400 };
  }
  const theirs = parseDsn(typeof header?.dsn === "string" ? header.dsn : undefined);
  if (!theirs || theirs.host !== ours.host || theirs.projectId !== ours.projectId || theirs.publicKey !== ours.publicKey) return { ok: false, status: 400 };
  let event: Event | null = null;
  for (let items = 0; pos < bytes.length; items++) {
    if (items >= MAX_ITEMS) return { ok: false, status: 400 };
    const headerLine = line();
    if (headerLine === null) break;
    if (!headerLine.trim()) continue;
    let item: { type?: unknown; length?: unknown };
    try {
      item = JSON.parse(headerLine);
    } catch {
      return { ok: false, status: 400 };
    }
    let payload: Uint8Array;
    if (typeof item.length === "number" && Number.isInteger(item.length) && item.length >= 0) {
      payload = bytes.subarray(pos, pos + item.length);
      pos += item.length;
      if (bytes[pos] === 10) pos++;
    } else {
      const text = line() ?? "";
      payload = new TextEncoder().encode(text);
    }
    // Only error events. Sessions, client reports, attachments, replays and traces are dropped.
    if (item.type !== "event" || event) continue;
    try {
      const parsed = JSON.parse(decoder.decode(payload)) as Event;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) event = parsed;
    } catch {
      return { ok: false, status: 400 };
    }
  }
  if (!event) return { ok: false, status: 200 };
  const sdk = header.sdk && typeof header.sdk === "object" ? { name: String(header.sdk.name ?? "").slice(0, 100), version: String(header.sdk.version ?? "").slice(0, 40) } : undefined;
  return { ok: true, event: sanitizeEvent(event), eventId: typeof header.event_id === "string" ? header.event_id.slice(0, 64) : undefined, sdk };
}

export interface Forwarded {
  status: number;
  headers: Record<string, string>;
}

/** Cleans an envelope's event and sends a fresh envelope to Sentry; returns what to answer the browser. */
export async function forwardEnvelope(bytes: Uint8Array, ourDsn: string | undefined, fetchFn: typeof fetch = fetch): Promise<Forwarded> {
  if (bytes.byteLength > MAX_ENVELOPE_BYTES) return { status: 413, headers: {} };
  const parsed = parseEnvelope(bytes, ourDsn);
  if (!parsed.ok) return { status: parsed.status, headers: {} };
  const ours = parseDsn(ourDsn)!;
  const body = [
    JSON.stringify({ event_id: parsed.eventId ?? parsed.event.event_id, sent_at: new Date().toISOString(), dsn: ourDsn, ...(parsed.sdk ? { sdk: parsed.sdk } : {}) }),
    JSON.stringify({ type: "event" }),
    JSON.stringify(parsed.event),
  ].join("\n");
  try {
    const res = await fetchFn(`https://${ours.host}/api/${ours.projectId}/envelope/`, {
      method: "POST",
      body,
      headers: { "Content-Type": "application/x-sentry-envelope" },
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });
    // Sentry's rate limits go back to the browser, so its SDK backs off.
    const headers: Record<string, string> = {};
    for (const h of ["Retry-After", "X-Sentry-Rate-Limits"]) {
      const v = res.headers.get(h);
      if (v) headers[h] = v;
    }
    return { status: res.status, headers };
  } catch {
    return { status: 502, headers: {} };
  }
}
