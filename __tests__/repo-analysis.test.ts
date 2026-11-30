import { beforeEach, describe, expect, it } from 'vitest';
import { analyzeRepoFiles, mergeFindings } from '@/lib/repo-analysis';
import { resetAiCache } from '@/lib/ai-cache';
import { runRules } from '@/lib/rules';
import { normalizeBuildLog } from '@/lib/log-normalizer';
import type { GitHubFile } from '@/lib/github/client';

const file = (path: string, content: string): GitHubFile => ({ path, content, size: content.length });
const pkg = (scripts: Record<string, string>) => file('package.json', JSON.stringify({ name: 'a', scripts, dependencies: { next: '15' } }, null, 2) + '\n');

describe('analyzeRepoFiles (deterministic snapshot cache)', () => {
  beforeEach(() => resetAiCache());

  it('computes the snapshot and repo-only findings', async () => {
    const result = await analyzeRepoFiles([pkg({ dev: 'next dev' })], 'o/r', 'main');
    expect(result.snapshot.framework).toBe('Next.js');
    expect(result.findings.map(f => f.ruleId)).toEqual(['missing-build-script']);
    expect(result.cached).toBe(false);
  });

  it('serves the same files from cache the second time', async () => {
    const files = [pkg({ dev: 'next dev' })];
    const first = await analyzeRepoFiles(files, 'o/r', 'main');
    const second = await analyzeRepoFiles(files.map(f => ({ ...f })), 'o/r', 'main');
    expect(second.cached).toBe(true);
    expect(second.snapshot).toEqual(first.snapshot);
    expect(second.findings).toEqual(first.findings);
    expect(second.contextHash).toBe(first.contextHash);
  });

  it('misses the cache when any file changes', async () => {
    await analyzeRepoFiles([pkg({ dev: 'next dev' }), file('src/a.ts', 'one')], 'o/r', 'main');
    const changed = await analyzeRepoFiles([pkg({ dev: 'next dev' }), file('src/a.ts', 'two')], 'o/r', 'main');
    expect(changed.cached).toBe(false);
  });

  it('exposes a context hash that depends on config files only, for stable run-to-run comparison', async () => {
    const a = await analyzeRepoFiles([pkg({ dev: 'x' }), file('src/a.ts', 'one')], 'o/r', 'main');
    const b = await analyzeRepoFiles([pkg({ dev: 'x' }), file('src/a.ts', 'two')], 'o/r', 'main');
    expect(a.contextHash).toBe(b.contextHash);
    const c = await analyzeRepoFiles([pkg({ dev: 'y' })], 'o/r', 'main');
    expect(c.contextHash).not.toBe(a.contextHash);
  });
});

describe('mergeFindings', () => {
  it('ranks repo and log findings together and respects the cap', () => {
    const files = [pkg({ dev: 'next dev' })];
    const repo = runRules({ files, log: null, snapshot: { packageManager: 'npm', framework: 'Next.js' } }, { only: 'repo', max: Infinity }).findings;
    const log = runRules({ files: [], log: normalizeBuildLog('Error: FUNCTION_INVOCATION_TIMEOUT\nHydration failed'), snapshot: {} }, { only: 'log', max: Infinity }).findings;
    const merged = mergeFindings(repo, log, 2);
    expect(merged).toHaveLength(2);
    expect(merged[0].severity).toBe('critical');
  });
});
