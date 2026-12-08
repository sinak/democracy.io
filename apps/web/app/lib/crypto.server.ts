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
