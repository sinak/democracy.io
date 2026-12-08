// HMAC signing for requests from the Worker to the POTC relay.
// Uses Web Crypto only, so it runs in Cloudflare Workers and in Node 22.
//
// Canonical string: `${timestamp}\n${METHOD}\n${path}\n${sha256hex(body)}`
// Headers: x-dio-timestamp (unix seconds), x-dio-signature (hex HMAC-SHA256).

export const RELAY_TIMESTAMP_HEADER = 'x-dio-timestamp';
export const RELAY_SIGNATURE_HEADER = 'x-dio-signature';
export const RELAY_MAX_SKEW_SECONDS = 300;

const encoder = new TextEncoder();

function toHex(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer), (b) => b.toString(16).padStart(2, '0')).join('');
}

async function sha256Hex(data: string): Promise<string> {
  return toHex(await crypto.subtle.digest('SHA-256', encoder.encode(data)));
}

async function hmacKey(secret: string): Promise<CryptoKey> {
  if (secret.length < 32) {
    throw new Error('Relay secret must be at least 32 characters');
  }
  return crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
    'verify',
  ]);
}

async function canonical(timestamp: string, method: string, path: string, body: string): Promise<string> {
  return `${timestamp}\n${method.toUpperCase()}\n${path}\n${await sha256Hex(body)}`;
}

export async function signRelayRequest(
  secret: string,
  method: string,
  path: string,
  body: string,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): Promise<Record<string, string>> {
  const timestamp = String(nowSeconds);
  const key = await hmacKey(secret);
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(await canonical(timestamp, method, path, body)));
  return {
    [RELAY_TIMESTAMP_HEADER]: timestamp,
    [RELAY_SIGNATURE_HEADER]: toHex(signature),
  };
}

export type RelayVerifyResult = { ok: true } | { ok: false; reason: 'missing' | 'stale' | 'bad_signature' };

export async function verifyRelayRequest(
  secret: string,
  method: string,
  path: string,
  body: string,
  timestampHeader: string | null | undefined,
  signatureHeader: string | null | undefined,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): Promise<RelayVerifyResult> {
  if (!timestampHeader || !signatureHeader || !/^\d+$/.test(timestampHeader) || !/^[0-9a-f]{64}$/.test(signatureHeader)) {
    return { ok: false, reason: 'missing' };
  }
  if (Math.abs(nowSeconds - Number(timestampHeader)) > RELAY_MAX_SKEW_SECONDS) {
    return { ok: false, reason: 'stale' };
  }
  const key = await hmacKey(secret);
  const signatureBytes = new Uint8Array(signatureHeader.match(/../g)!.map((h) => parseInt(h, 16)));
  // crypto.subtle.verify compares in constant time.
  const valid = await crypto.subtle.verify(
    'HMAC',
    key,
    signatureBytes,
    encoder.encode(await canonical(timestampHeader, method, path, body)),
  );
  return valid ? { ok: true } : { ok: false, reason: 'bad_signature' };
}
