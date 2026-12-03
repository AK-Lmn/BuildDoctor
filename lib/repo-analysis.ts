/**
 * Repository-side deterministic analysis, cached by content.
 * Separate from the build-log phase so streaming can emit each as soon as it is ready.
 */

import { LIMITS } from './config';
import { detectProject } from './detect-project';
import { getCache, hashConfigFiles } from './ai-cache';
import { createHash } from 'node:crypto';
import { rankFindings, runRules } from './rules';
import type { GitHubFile } from './github/client';
import type { DeterministicFinding, ProjectSnapshot } from './types';

export interface RepoAnalysis {
  snapshot: ProjectSnapshot;
  /** Findings from repo rules only, unranked-capped (merge with log findings via mergeFindings). */
  findings: DeterministicFinding[];
  /** SHA-256 of the config files. Stable across runs when configuration is unchanged. */
  contextHash: string;
  /** Rules evaluated against this repository. */
  rulesRun: number;
  cached: boolean;
}

type CachedRepoAnalysis = Omit<RepoAnalysis, 'cached'>;

function hashAllFiles(files: GitHubFile[]): string {
  const hash = createHash('sha256');
  for (const f of [...files].sort((a, b) => a.path.localeCompare(b.path))) {
    hash.update(f.path).update('\0').update(f.content).update('\0');
  }
  return hash.digest('hex');
}

export async function analyzeRepoFiles(files: GitHubFile[], repositoryName: string, ref?: string): Promise<RepoAnalysis> {
  const cache = getCache<CachedRepoAnalysis>('repo-analysis');
  // Every fetched file feeds the snapshot (env vars, TS usage), so the cache key covers all of them.
  const key = `${repositoryName}\0${ref ?? ''}\0${hashAllFiles(files)}`;
  const hit = await cache.get(key);
  if (hit) return { ...hit, cached: true };

  const snapshot = detectProject(files, repositoryName, ref);
  const { findings, rulesRun } = runRules({ files, log: null, snapshot }, { only: 'repo', max: Infinity });
  const value: CachedRepoAnalysis = { snapshot, findings, contextHash: hashConfigFiles(files), rulesRun };
  await cache.set(key, value);
  return { ...value, cached: false };
}

/** Combines findings from separate phases into one ranked, capped list. */
export function mergeFindings(
  repo: DeterministicFinding[],
  log: DeterministicFinding[],
  max: number = LIMITS.FINDINGS_MAX
): DeterministicFinding[] {
  return rankFindings([...repo, ...log]).slice(0, max);
}
