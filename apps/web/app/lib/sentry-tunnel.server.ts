// /api/diag: the browser's Sentry reports come here and the Worker passes them
// on, so Sentry sees a Cloudflare address instead of the visitor's and content
// blockers don't drop them. The DSN is public, so anyone could post here: the
// envelope is taken apart, only one error event for our own project is kept,
// it is rebuilt field by field with sanitizeEvent, its environment and release
// are set from our own settings, and a fresh envelope is sent. Nothing from the
// visitor's request but that event goes along.
import type { Event } from "@sentry/browser";
import { sanitizeEvent } from "./error-privacy";
import type { SentryBrowserConfig } from "./diag-client";

export const MAX_ENVELOPE_BYTES = 256 * 1024;
const MAX_ITEMS = 10;
const UPSTREAM_TIMEOUT_MS = 10_000;

interface Dsn {
  host: string;
  projectId: string;
  publicKey: string;
}

export function parseDsn(dsn: string | undefined): Dsn | null {
  // The DSN in an envelope comes from whoever posted it: short, and parsed without backtracking.
  if (!dsn || dsn.length > 500) return null;
  try {
    const u = new URL(dsn);
    const projectId = /^\/(\d{1,20})\/?$/.exec(u.pathname)?.[1];
    if (u.protocol !== "https:" || !u.username || !projectId) return null;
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
  if (!isObj(header)) return { ok: false, status: 400 };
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
    if (!isObj(item)) return { ok: false, status: 400 };
    let payload: Uint8Array;
    if (typeof item.length === "number" && Number.isInteger(item.length) && item.length >= 0) {
      // A stated length past the end means a cut-off envelope.
      if (pos + item.length > bytes.length) return { ok: false, status: 400 };
      payload = bytes.subarray(pos, pos + item.length);
      pos += item.length;
      if (bytes[pos] === 10) pos++;
    } else {
      const text = line() ?? "";
      payload = new TextEncoder().encode(text);
    }
    // Only error events. Sessions, client reports, attachments, replays and traces are dropped.
    if (item.type !== "event" || event) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(decoder.decode(payload));
    } catch {
      return { ok: false, status: 400 };
    }
    if (isErrorEvent(parsed)) event = parsed as Event;
  }
  if (!event) return { ok: false, status: 200 };
  let clean: Event;
  try {
    clean = sanitizeEvent(event);
  } catch {
    return { ok: false, status: 400 };
  }
  if (!clean.exception?.values?.length && !clean.message && !clean.logentry) return { ok: false, status: 400 };
  // Only our own SDK's name and a plain version number; anything else in the header is dropped.
  const sdk =
    isObj(header.sdk) && header.sdk.name === "sentry.javascript.browser" && typeof header.sdk.version === "string" && /^\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(header.sdk.version)
      ? { name: header.sdk.name, version: header.sdk.version }
      : undefined;
  const eventId = typeof header.event_id === "string" && /^[0-9a-f]{32}$/i.test(header.event_id) ? header.event_id : clean.event_id;
  return { ok: true, event: clean, eventId, sdk };
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * An error event, not a transaction, replay, feedback or anything else dressed
 * up with an "event" item header: no payload type, and an exception or message.
 */
function isErrorEvent(v: unknown): boolean {
  if (!isObj(v) || v.type !== undefined) return false;
  const values = isObj(v.exception) ? v.exception.values : undefined;
  return (Array.isArray(values) && values.length > 0) || typeof v.message === "string" || isObj(v.logentry);
}

export interface Forwarded {
  status: number;
  headers: Record<string, string>;
}

/**
 * Cleans an envelope's event and sends a fresh envelope to Sentry; returns what
 * to answer the browser. Environment and release come from our own settings,
 * so nobody can post events as another release.
 */
export async function forwardEnvelope(
  bytes: Uint8Array,
  config: SentryBrowserConfig,
  fetchFn: typeof fetch = fetch,
  /** Asked only once a valid error event has been built: false answers 429 (the site-wide limit). */
  allow: () => Promise<boolean> = async () => true,
): Promise<Forwarded> {
  if (bytes.byteLength > MAX_ENVELOPE_BYTES) return { status: 413, headers: {} };
  const ourDsn = config.dsn;
  let parsed: Parsed;
  try {
    parsed = parseEnvelope(bytes, ourDsn);
  } catch {
    // Malformed input is the sender's problem: a 400, never an error report of our own.
    return { status: 400, headers: {} };
  }
  if (!parsed.ok) return { status: parsed.status, headers: {} };
  if (!(await allow())) return { status: 429, headers: { "Retry-After": "3600" } };
  const ours = parseDsn(ourDsn)!;
  delete parsed.event.environment;
  delete parsed.event.release;
  if (config.environment) parsed.event.environment = config.environment;
  if (config.release) parsed.event.release = config.release;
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
