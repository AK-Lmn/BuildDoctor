/**
 * In-memory sliding-window rate limiter.
 *
 * Per instance and best effort: on serverless each warm instance counts separately, so this is a floor,
 * not a guarantee. Put a platform firewall rule in front of it for hard limits. The interface is small on
 * purpose so a shared store (Redis, KV) can replace the Map later.
 */

export interface RateDecision {
  allowed: boolean;
  limit: number;
  remaining: number;
  /** Seconds until the next request would be allowed. 0 when allowed. */
  retryAfterSec: number;
}

export interface LimiterOptions {
  limit: number;
  windowMs: number;
  /** Upper bound on tracked keys; the least recently used are dropped first. */
  maxKeys?: number;
}

export class SlidingWindowLimiter {
  private readonly hits = new Map<string, number[]>();

  constructor(private readonly options: LimiterOptions) {}

  /** Records a hit if allowed. Refused attempts are not recorded, so hammering a limit does not extend it. */
  check(key: string, now: number = Date.now()): RateDecision {
    const { limit, windowMs } = this.options;
    const recent = (this.hits.get(key) ?? []).filter(t => t > now - windowMs);

    if (recent.length >= limit) {
      this.touch(key, recent);
      return { allowed: false, limit, remaining: 0, retryAfterSec: Math.max(1, Math.ceil((recent[0] + windowMs - now) / 1000)) };
    }

    recent.push(now);
    this.touch(key, recent);
    return { allowed: true, limit, remaining: limit - recent.length, retryAfterSec: 0 };
  }

  size(): number {
    return this.hits.size;
  }

  /** Re-inserting moves the key to the end of the Map, which is what makes eviction least-recently-used. */
  private touch(key: string, hits: number[]) {
    this.hits.delete(key);
    this.hits.set(key, hits);
    const max = this.options.maxKeys ?? 10_000;
    while (this.hits.size > max) {
      this.hits.delete(this.hits.keys().next().value as string);
    }
  }
}
