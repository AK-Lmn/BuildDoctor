import { beforeEach, describe, expect, it } from 'vitest';
import { SlidingWindowLimiter } from '@/lib/rate-limit';
import { aiPolicyFor, authorize, resetPolicyState } from '@/lib/policy';

describe('SlidingWindowLimiter', () => {
  it('allows up to the limit inside the window, then refuses with a retry time', () => {
    const limiter = new SlidingWindowLimiter({ limit: 3, windowMs: 60_000 });
    const t = 1_000_000;
    expect([0, 1, 2].map(i => limiter.check('ip', t + i * 1000).allowed)).toEqual([true, true, true]);
    const denied = limiter.check('ip', t + 3000);
    expect(denied).toMatchObject({ allowed: false, remaining: 0 });
    expect(denied.retryAfterSec).toBe(57); // the oldest hit ages out at t + 60s
  });

  it('recovers as old hits leave the window', () => {
    const limiter = new SlidingWindowLimiter({ limit: 2, windowMs: 10_000 });
    limiter.check('ip', 0);
    limiter.check('ip', 1000);
    expect(limiter.check('ip', 5000).allowed).toBe(false);
    expect(limiter.check('ip', 10_001).allowed).toBe(true);
  });

  it('keeps keys independent and does not count refused requests against the key', () => {
    const limiter = new SlidingWindowLimiter({ limit: 1, windowMs: 10_000 });
    expect(limiter.check('a', 0).allowed).toBe(true);
    expect(limiter.check('b', 0).allowed).toBe(true);
    expect(limiter.check('a', 1).allowed).toBe(false);
    expect(limiter.check('a', 2).allowed).toBe(false);
    expect(limiter.check('a', 10_001).allowed).toBe(true); // refused attempts did not extend the block
  });

  it('forgets idle keys so memory cannot grow without bound', () => {
    const limiter = new SlidingWindowLimiter({ limit: 5, windowMs: 1000, maxKeys: 3 });
    for (let i = 0; i < 10; i++) limiter.check(`ip-${i}`, i);
    expect(limiter.size()).toBeLessThanOrEqual(3);
  });
});

const req = (headers: Record<string, string> = {}) => new Request('http://localhost/api/diagnose', { method: 'POST', headers });

describe('authorize', () => {
  beforeEach(() => {
    resetPolicyState();
    delete process.env.BUILDDOCTOR_API_TOKENS;
    delete process.env.BUILDDOCTOR_AI_DAILY_CAP;
  });

  it('treats a request with no token as anonymous, keyed by the client IP', () => {
    const result = authorize(req({ 'x-forwarded-for': '203.0.113.7, 10.0.0.1' }), 0);
    expect(result).toMatchObject({ ok: true, identity: { tier: 'anonymous', id: 'ip:203.0.113.7' } });
  });

  it('rate limits anonymous clients per IP', () => {
    const results = Array.from({ length: 16 }, (_, i) => authorize(req({ 'x-forwarded-for': '198.51.100.1' }), i));
    expect(results.slice(0, 15).every(r => r.ok)).toBe(true);
    expect(results[15]).toMatchObject({ ok: false, status: 429, code: 'RATE_LIMITED' });
    expect(authorize(req({ 'x-forwarded-for': '198.51.100.2' }), 20)).toMatchObject({ ok: true });
  });

  it('gives a valid API token a higher limit, keyed by the token and not the IP', () => {
    process.env.BUILDDOCTOR_API_TOKENS = 'tok_aaaaaaaaaaaaaaaaaaaa,tok_bbbbbbbbbbbbbbbbbbbb';
    const headers = { authorization: 'Bearer tok_aaaaaaaaaaaaaaaaaaaa', 'x-forwarded-for': '198.51.100.9' };
    const results = Array.from({ length: 60 }, (_, i) => authorize(req(headers), i));
    expect(results.every(r => r.ok && r.identity.tier === 'token')).toBe(true);
    const id = (results[0] as { identity: { id: string } }).identity.id;
    expect(id).toMatch(/^token:[0-9a-f]{12}$/);
    expect(id).not.toContain('tok_aaaa'); // the secret never becomes a key or a log line
  });

  it('rejects a token that is not configured instead of quietly downgrading it', () => {
    process.env.BUILDDOCTOR_API_TOKENS = 'tok_aaaaaaaaaaaaaaaaaaaa';
    expect(authorize(req({ authorization: 'Bearer wrong-token-value-here' }), 0)).toMatchObject({ ok: false, status: 401, code: 'INVALID_TOKEN' });
  });

  it('rejects any token when none are configured', () => {
    expect(authorize(req({ authorization: 'Bearer anything-at-all-12345' }), 0)).toMatchObject({ ok: false, status: 401 });
  });
});

describe('aiPolicyFor', () => {
  beforeEach(() => {
    resetPolicyState();
    delete process.env.BUILDDOCTOR_API_TOKENS;
    delete process.env.BUILDDOCTOR_AI_DAILY_CAP;
  });
  const anon = { id: 'ip:203.0.113.7', tier: 'anonymous' as const };

  it('allows AI by default', () => {
    expect(aiPolicyFor(anon, undefined, 0)).toEqual({ allowed: true });
  });

  it('skips AI when the request opts out, without spending budget', () => {
    expect(aiPolicyFor(anon, false, 0)).toEqual({ allowed: false, reason: 'skipped' });
    for (let i = 0; i < 8; i++) expect(aiPolicyFor(anon, undefined, i).allowed).toBe(true); // full anonymous budget is intact
  });

  it('caps AI calls per identity per hour, but never blocks the deterministic report', () => {
    const results = Array.from({ length: 9 }, (_, i) => aiPolicyFor(anon, undefined, i));
    expect(results.slice(0, 8).every(r => r.allowed)).toBe(true);
    expect(results[8]).toEqual({ allowed: false, reason: 'budget-exhausted' });
  });

  it('applies a server-wide daily cap across all identities', () => {
    process.env.BUILDDOCTOR_AI_DAILY_CAP = '3';
    const ids = ['a', 'b', 'c', 'd'].map(n => ({ id: `ip:${n}`, tier: 'anonymous' as const }));
    expect(ids.map((id, i) => aiPolicyFor(id, undefined, i).allowed)).toEqual([true, true, true, false]);
  });

  it('starts a new daily budget the next UTC day', () => {
    process.env.BUILDDOCTOR_AI_DAILY_CAP = '1';
    const day = 24 * 3600 * 1000;
    expect(aiPolicyFor({ id: 'ip:a', tier: 'anonymous' }, undefined, 0).allowed).toBe(true);
    expect(aiPolicyFor({ id: 'ip:b', tier: 'anonymous' }, undefined, 1000).allowed).toBe(false);
    expect(aiPolicyFor({ id: 'ip:c', tier: 'anonymous' }, undefined, day + 1000).allowed).toBe(true);
  });
});
