/**
 * Deterministic diagnostic engine facade.
 * The checks themselves live in lib/rules/ (one file per rule); this module keeps the
 * long-standing entry point and runs BEFORE AI synthesis.
 */

import type { GitHubFile } from './github/client';
import type { DeterministicFinding, NormalizedLog, ProjectSnapshot } from './types';
import { rankFindings, runRules } from './rules';

export { rankFindings };

export function runDeterministicDiagnostics(
  log: NormalizedLog | null,
  files: GitHubFile[],
  snapshot: Partial<ProjectSnapshot>
): DeterministicFinding[] {
  return runRules({ files, log, snapshot }).findings;
}
