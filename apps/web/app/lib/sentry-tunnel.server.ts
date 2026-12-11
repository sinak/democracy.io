// /api/diag: the browser's Sentry reports come here and the Worker passes them
// on, so Sentry sees Cloudflare's address instead of the visitor's and ad
// blockers don't drop them. Only envelopes for our own DSN are forwarded, and
// nothing from the visitor's request goes along but the body.

export const MAX_ENVELOPE_BYTES = 256 * 1024;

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

/** Where an envelope for our project goes, or null if the envelope names another DSN (or none). */
export function envelopeTarget(envelope: string, ourDsn: string | undefined): string | null {
  const ours = parseDsn(ourDsn);
  if (!ours) return null;
  const firstLine = envelope.slice(0, Math.min(envelope.length, 4096)).split("\n", 1)[0];
  let header: { dsn?: unknown };
  try {
    header = JSON.parse(firstLine) as { dsn?: unknown };
  } catch {
    return null;
  }
  const theirs = parseDsn(typeof header?.dsn === "string" ? header.dsn : undefined);
  if (!theirs || theirs.host !== ours.host || theirs.projectId !== ours.projectId || theirs.publicKey !== ours.publicKey) return null;
  return `https://${ours.host}/api/${ours.projectId}/envelope/`;
}

export async function forwardEnvelope(body: ArrayBuffer, ourDsn: string | undefined, fetchFn: typeof fetch = fetch): Promise<number> {
  if (body.byteLength > MAX_ENVELOPE_BYTES) return 413;
  const target = envelopeTarget(new TextDecoder().decode(body.slice(0, 4096)), ourDsn);
  if (!target) return 400;
  try {
    const res = await fetchFn(target, { method: "POST", body, headers: { "Content-Type": "application/x-sentry-envelope" } });
    // Sentry's own status (429 when over quota) lets the SDK back off.
    return res.status;
  } catch {
    return 502;
  }
}
