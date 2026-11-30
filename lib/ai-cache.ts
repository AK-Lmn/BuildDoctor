/**
 * Cache layer for AI synthesis and deterministic repo snapshots.
 *
 * In-memory LRU behind a small async interface, so a durable store (KV, Redis, Postgres) can be
 * swapped in later without touching callers. On serverless it is per-instance and best-effort:
 * a warm instance skips repeat model calls, a cold one simply recomputes.
 *
 * Keys are SHA-256 hashes of already-redacted content, so no secret ever becomes a cache key.
 */

import { createHash } from 'node:crypto';
import type { GitHubFile } from './github/client';

export interface CacheStore<T> {
  get(key: string): Promise<T | undefined>;
  set(key: string, value: T): Promise<void>;
}

export interface LruOptions {
  maxEntries: number;
  ttlMs: number;
}

export class LruCache<T> implements CacheStore<T> {
  private readonly entries = new Map<string, { value: T; expiresAt: number }>();
  private hits = 0;
  private misses = 0;

  constructor(private readonly options: LruOptions) {}

  async get(key: string): Promise<T | undefined> {
    const entry = this.entries.get(key);
    if (!entry || entry.expiresAt <= Date.now()) {
      if (entry) this.entries.delete(key);
      this.misses++;
      return undefined;
    }
    // Re-insert to mark as most recently used (Map preserves insertion order).
    this.entries.delete(key);
    this.entries.set(key, entry);
    this.hits++;
    return entry.value;
  }

  async set(key: string, value: T): Promise<void> {
    this.entries.delete(key);
    this.entries.set(key, { value, expiresAt: Date.now() + this.options.ttlMs });
    while (this.entries.size > this.options.maxEntries) {
      const oldest = this.entries.keys().next().value as string;
      this.entries.delete(oldest);
    }
  }

  stats() {
    return { hits: this.hits, misses: this.misses, size: this.entries.size };
  }

  clear() {
    this.entries.clear();
    this.hits = 0;
    this.misses = 0;
  }
}

// ── Hashing ───────────────────────────────────────────────────────────────────

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

const CONFIG_NAMES = new Set([
  'package.json', 'package-lock.json', 'npm-shrinkwrap.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lock',
  'tsconfig.json', 'jsconfig.json', 'next.config.js', 'next.config.mjs', 'next.config.ts',
  'vite.config.js', 'vite.config.ts', 'vitest.config.js', 'vitest.config.ts',
  'eslint.config.js', 'eslint.config.mjs', 'eslint.config.ts', '.eslintrc', '.eslintrc.json', '.eslintrc.js',
  '.npmrc', '.nvmrc', '.node-version', 'vercel.json', 'netlify.toml', 'turbo.json', 'nx.json', 'wrangler.toml',
]);

export const isConfigFile = (path: string) =>
  CONFIG_NAMES.has(path.split('/').pop()!) || path.startsWith('.github/workflows/');

/** Order-independent SHA-256 over the repository's (redacted) configuration files only. */
export function hashConfigFiles(files: GitHubFile[]): string {
  const material = files
    .filter(f => isConfigFile(f.path))
    .map(f => `${f.path}\0${f.content}`)
    .sort()
    .join('\n\0\n');
  return sha256(material);
}

/** Cache key for a model call. Includes the model so tiers never share answers. */
export function hashPrompt(model: string, prompt: string): string {
  return sha256(`${model}\0${prompt}`);
}

// ── Process-wide caches ───────────────────────────────────────────────────────

const REGISTRY_KEY = Symbol.for('builddoctor.caches');
type Registry = Map<string, LruCache<unknown>>;

function registry(): Registry {
  const g = globalThis as unknown as Record<symbol, Registry | undefined>;
  return (g[REGISTRY_KEY] ??= new Map());
}

/** Named cache that survives dev-server module reloads. */
export function getCache<T>(name: string, options: LruOptions = { maxEntries: 100, ttlMs: 60 * 60 * 1000 }): LruCache<T> {
  const reg = registry();
  if (!reg.has(name)) reg.set(name, new LruCache<unknown>(options));
  return reg.get(name) as LruCache<T>;
}

/** Clears every cache. Used by tests. */
export function resetAiCache(): void {
  for (const cache of registry().values()) cache.clear();
}
