import { describe, expect, it } from 'vitest';
import { signRelayRequest, verifyRelayRequest } from '../src/relay-signature.ts';

const SECRET = 'test-secret-that-is-at-least-32-characters-long';
const NOW = 1_796_400_000;
const BODY = JSON.stringify({ bio_ids: ['S001150'] });

async function signed(overrides: Partial<{ secret: string; method: string; path: string; body: string; now: number }> = {}) {
  const h = await signRelayRequest(
    overrides.secret ?? SECRET,
    overrides.method ?? 'POST',
    overrides.path ?? '/retrieve-form-elements',
    overrides.body ?? BODY,
    overrides.now ?? NOW,
  );
  return { ts: h['x-dio-timestamp'], sig: h['x-dio-signature'] };
}

describe('relay request signatures', () => {
  it('accepts a request signed with the same secret, method, path and body', async () => {
    const { ts, sig } = await signed();
    expect(await verifyRelayRequest(SECRET, 'POST', '/retrieve-form-elements', BODY, ts, sig, NOW)).toEqual({ ok: true });
  });

  it('rejects a body changed after signing', async () => {
    const { ts, sig } = await signed();
    const tampered = JSON.stringify({ bio_ids: ['M000133'] });
    expect(await verifyRelayRequest(SECRET, 'POST', '/retrieve-form-elements', tampered, ts, sig, NOW)).toEqual({
      ok: false,
      reason: 'bad_signature',
    });
  });

  it('rejects a signature replayed against a different path', async () => {
    const { ts, sig } = await signed({ path: '/retrieve-form-elements' });
    expect(await verifyRelayRequest(SECRET, 'POST', '/fill-out-form', BODY, ts, sig, NOW)).toEqual({
      ok: false,
      reason: 'bad_signature',
    });
  });

  it('rejects a signature made with another secret', async () => {
    const { ts, sig } = await signed({ secret: 'another-secret-that-is-also-32-characters-long' });
    expect((await verifyRelayRequest(SECRET, 'POST', '/retrieve-form-elements', BODY, ts, sig, NOW)).ok).toBe(false);
  });

  it('rejects requests older or newer than five minutes', async () => {
    const { ts, sig } = await signed({ now: NOW - 301 });
    expect(await verifyRelayRequest(SECRET, 'POST', '/retrieve-form-elements', BODY, ts, sig, NOW)).toEqual({
      ok: false,
      reason: 'stale',
    });
    const future = await signed({ now: NOW + 301 });
    expect((await verifyRelayRequest(SECRET, 'POST', '/retrieve-form-elements', BODY, future.ts, future.sig, NOW)).ok).toBe(false);
  });

  it('rejects missing or malformed headers without throwing', async () => {
    expect(await verifyRelayRequest(SECRET, 'POST', '/x', BODY, null, null, NOW)).toEqual({ ok: false, reason: 'missing' });
    expect(await verifyRelayRequest(SECRET, 'POST', '/x', BODY, String(NOW), 'not-hex', NOW)).toEqual({ ok: false, reason: 'missing' });
  });

  it('refuses short secrets', async () => {
    await expect(signRelayRequest('short', 'POST', '/x', BODY, NOW)).rejects.toThrow(/32 characters/);
  });
});
