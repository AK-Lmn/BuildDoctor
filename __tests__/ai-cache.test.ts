import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LruCache, hashConfigFiles, hashPrompt } from '@/lib/ai-cache';
import type { GitHubFile } from '@/lib/github/client';

const file = (path: string, content: string): GitHubFile => ({ path, content, size: content.length });

describe('LruCache', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('evicts the least recently used entry when full', async () => {
    const cache = new LruCache<string>({ maxEntries: 2, ttlMs: 60_000 });
    await cache.set('a', '1');
    await cache.set('b', '2');
    await cache.get('a'); // a is now most recent
    await cache.set('c', '3');
    expect(await cache.get('b')).toBeUndefined();
    expect(await cache.get('a')).toBe('1');
    expect(await cache.get('c')).toBe('3');
  });

  it('expires entries after the TTL', async () => {
    const cache = new LruCache<string>({ maxEntries: 5, ttlMs: 1000 });
    await cache.set('a', '1');
    vi.advanceTimersByTime(999);
    expect(await cache.get('a')).toBe('1');
    vi.advanceTimersByTime(2);
    expect(await cache.get('a')).toBeUndefined();
  });

  it('reports hit/miss stats', async () => {
    const cache = new LruCache<string>({ maxEntries: 5, ttlMs: 1000 });
    await cache.set('a', '1');
    await cache.get('a');
    await cache.get('zzz');
    expect(cache.stats()).toEqual({ hits: 1, misses: 1, size: 1 });
  });
});

describe('hashing', () => {
  it('hashes only config files, independent of order, and changes when a config file changes', () => {
    const a = [file('package.json', '{"a":1}'), file('tsconfig.json', '{}'), file('src/index.ts', 'one')];
    const reordered = [a[2], a[1], a[0]];
    expect(hashConfigFiles(a)).toBe(hashConfigFiles(reordered));
    expect(hashConfigFiles(a)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashConfigFiles([a[0], a[1], file('src/index.ts', 'two')])).toBe(hashConfigFiles(a));
    expect(hashConfigFiles([file('package.json', '{"a":2}'), a[1], a[2]])).not.toBe(hashConfigFiles(a));
  });

  it('keys prompts by model so a tier change never serves the wrong cached answer', () => {
    expect(hashPrompt('gemini-3.5-flash', 'p')).not.toBe(hashPrompt('gemini-2.5-pro', 'p'));
    expect(hashPrompt('m', 'p')).toBe(hashPrompt('m', 'p'));
  });
});
