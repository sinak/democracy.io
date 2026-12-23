// Small Web Crypto helpers shared by sessions, signed form state and hashing.
const enc = new TextEncoder();

export function toHex(buf: ArrayBuffer | Uint8Array): string {
  return Array.from(buf instanceof Uint8Array ? buf : new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function sha256Hex(s: string): Promise<string> {
  return toHex(await crypto.subtle.digest("SHA-256", enc.encode(s)));
}

export function randomToken(bytes = 32): string {
  const a = new Uint8Array(bytes);
  crypto.getRandomValues(a);
  return toHex(a);
}

function b64url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromB64url(s: string): Uint8Array<ArrayBuffer> {
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0)) as Uint8Array<ArrayBuffer>;
}

async function hmac(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

/** Signs a JSON value so it can round-trip through the browser without being altered. */
export async function signValue(secret: string, value: unknown, ttlSeconds = 3600, now = Date.now()): Promise<string> {
  const payload = enc.encode(JSON.stringify({ v: value, exp: Math.floor(now / 1000) + ttlSeconds }));
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", await hmac(secret), payload));
  return `${b64url(payload)}.${b64url(sig)}`;
}

export async function verifyValue<T>(secret: string, token: string | null | undefined, now = Date.now()): Promise<T | null> {
  if (!token || !token.includes(".")) return null;
  const [p, s] = token.split(".");
  try {
    const payload = fromB64url(p);
    const ok = await crypto.subtle.verify("HMAC", await hmac(secret), fromB64url(s), payload);
    if (!ok) return null;
    const parsed = JSON.parse(new TextDecoder().decode(payload)) as { v: T; exp: number };
    if (parsed.exp < Math.floor(now / 1000)) return null;
    return parsed.v;
  } catch {
    return null;
  }
}

export async function hashIp(salt: string, ip: string | null): Promise<string | null> {
  return ip ? sha256Hex(`${salt}:${ip}`) : null;
}

/** An AES-GCM key derived from a secret, one per purpose, so a key for one use never opens another's data. */
async function sealKey(secret: string, purpose: string): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey("raw", enc.encode(secret), "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: enc.encode("democracy.io sealed values"), info: enc.encode(purpose) },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

/**
 * Encrypts a JSON value for storage. `bound` (for example the row's id) must be given again to open it,
 * so a sealed value copied to another row can't be read there.
 */
export async function sealValue(secret: string, purpose: string, value: unknown, bound: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: enc.encode(bound) }, await sealKey(secret, purpose), enc.encode(JSON.stringify(value)));
  return `v1.${b64url(iv)}.${b64url(new Uint8Array(ct))}`;
}

/** Opens a sealValue, or null if it was sealed with another secret, purpose or binding, or was altered. */
export async function openValue<T>(secret: string, purpose: string, sealed: string, bound: string): Promise<T | null> {
  const [v, iv, ct] = sealed.split(".");
  if (v !== "v1" || !iv || !ct) return null;
  try {
    const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromB64url(iv), additionalData: enc.encode(bound) }, await sealKey(secret, purpose), fromB64url(ct));
    return JSON.parse(new TextDecoder().decode(pt)) as T;
  } catch {
    return null;
  }
}

/** A one-way fingerprint with a separate signing key for each purpose. */
export async function fingerprint(secret: string, purpose: string, value: unknown): Promise<string> {
  const base = await crypto.subtle.importKey("raw", enc.encode(secret), "HKDF", false, ["deriveKey"]);
  const key = await crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: enc.encode("democracy.io fingerprints"), info: enc.encode(purpose) },
    base,
    { name: "HMAC", hash: "SHA-256", length: 256 },
    false,
    ["sign"],
  );
  return toHex(await crypto.subtle.sign("HMAC", key, enc.encode(JSON.stringify(value))));
}
