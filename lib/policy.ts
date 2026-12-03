/**
 * Who may call the API, how often, and how much model spend each caller can cause.
 *
 *   anonymous  the public web app: limited per client IP
 *   token      the Action and other integrations: a bearer token from BUILDDOCTOR_API_TOKENS, limited per token
 *
 * The deterministic report is never withheld because of an AI limit: when the model budget runs out
 * the request still succeeds, without synthesis.
 */

import crypto from 'node:crypto';
import { SlidingWindowLimiter } from './rate-limit';

export type Tier = 'anonymous' | 'token';
export interface Identity {
  id: string;
  tier: Tier;
}

export type AiPolicy =
  | { allowed: true }
  | { allowed: false; reason: 'skipped' | 'budget-exhausted' };

export type Access =
  | { ok: true; identity: Identity }
  | { ok: false; status: 401 | 429; code: 'INVALID_TOKEN' | 'RATE_LIMITED'; message: string; retryAfterSec?: number };

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

const LIMITS = {
  requests: { anonymous: { limit: 15, windowMs: 10 * MINUTE }, token: { limit: 120, windowMs: 10 * MINUTE } },
  ai: { anonymous: { limit: 8, windowMs: HOUR }, token: { limit: 60, windowMs: HOUR } },
} as const;

const DEFAULT_DAILY_AI_CAP = 500;

interface State {
  limiters: Map<string, SlidingWindowLimiter>;
  daily: { day: string; count: number };
}

const STATE_KEY = Symbol.for('builddoctor.policy');

function state(): State {
  const g = globalThis as unknown as Record<symbol, State | undefined>;
  return (g[STATE_KEY] ??= { limiters: new Map(), daily: { day: '', count: 0 } });
}

/** Clears every counter. Used by tests. */
export function resetPolicyState(): void {
  const g = globalThis as unknown as Record<symbol, State | undefined>;
  g[STATE_KEY] = undefined;
}

function limiter(kind: 'requests' | 'ai', tier: Tier): SlidingWindowLimiter {
  const name = `${kind}:${tier}`;
  const s = state();
  if (!s.limiters.has(name)) s.limiters.set(name, new SlidingWindowLimiter(LIMITS[kind][tier]));
  return s.limiters.get(name)!;
}

function configuredTokens(): string[] {
  return (process.env.BUILDDOCTOR_API_TOKENS ?? '').split(',').map(t => t.trim()).filter(Boolean);
}

/** Constant-time comparison so a token cannot be guessed one character at a time from response timing. */
function tokenMatches(given: string, expected: string): boolean {
  const a = crypto.createHash('sha256').update(given).digest();
  const b = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}

function clientIp(request: Request): string {
  const forwarded = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim();
  return forwarded || request.headers.get('x-real-ip')?.trim() || 'unknown';
}

export function authorize(request: Request, now: number = Date.now()): Access {
  const header = request.headers.get('authorization');
  let identity: Identity;

  if (header) {
    const token = /^Bearer\s+(.+)$/i.exec(header)?.[1]?.trim();
    const valid = token ? configuredTokens().some(expected => tokenMatches(token, expected)) : false;
    // A wrong token is a configuration mistake worth surfacing, not something to treat as anonymous.
    if (!token || !valid) return { ok: false, status: 401, code: 'INVALID_TOKEN', message: 'The API token is missing or not recognized.' };
    identity = { tier: 'token', id: `token:${crypto.createHash('sha256').update(token).digest('hex').slice(0, 12)}` };
  } else {
    identity = { tier: 'anonymous', id: `ip:${clientIp(request)}` };
  }

  const decision = limiter('requests', identity.tier).check(identity.id, now);
  if (!decision.allowed) {
    return {
      ok: false,
      status: 429,
      code: 'RATE_LIMITED',
      message: `Too many requests. Try again in ${decision.retryAfterSec} seconds.`,
      retryAfterSec: decision.retryAfterSec,
    };
  }
  return { ok: true, identity };
}

function dailyCap(): number {
  const raw = process.env.BUILDDOCTOR_AI_DAILY_CAP;
  if (raw === undefined || raw === '') return DEFAULT_DAILY_AI_CAP;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : DEFAULT_DAILY_AI_CAP;
}

/**
 * Decides whether this request may call the model, and spends budget if so.
 * `allowAi === false` is the caller's own opt-out (for example, private repository logs).
 */
export function aiPolicyFor(identity: Identity, allowAi: boolean | undefined, now: number = Date.now()): AiPolicy {
  if (allowAi === false) return { allowed: false, reason: 'skipped' };

  const s = state();
  const day = new Date(now).toISOString().slice(0, 10);
  if (s.daily.day !== day) s.daily = { day, count: 0 };
  if (s.daily.count >= dailyCap()) return { allowed: false, reason: 'budget-exhausted' };

  if (!limiter('ai', identity.tier).check(identity.id, now).allowed) return { allowed: false, reason: 'budget-exhausted' };

  s.daily.count++;
  return { allowed: true };
}
