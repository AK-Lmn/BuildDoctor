/**
 * Rule plugin contract. A rule is one isolated file under lib/rules/ exporting a Rule.
 * Rules are pure: they read a RuleContext and return findings (with optional verified diffs).
 */

import type { GitHubFile } from '../github/client';
import type {
  Confidence,
  DiagnosticCategory,
  EvidenceItem,
  NormalizedLog,
  ProjectSnapshot,
  RulePatch,
  Severity,
} from '../types';

export interface RuleContext {
  files: GitHubFile[];
  log: NormalizedLog | null;
  snapshot: Partial<ProjectSnapshot>;
}

export type RuleInput = 'repo' | 'log';

export interface RuleMeta {
  /** Kebab-case id; equals the rule's file name. */
  id: string;
  category: DiagnosticCategory;
  /** Must equal CATEGORY_TO_CODE[category]. */
  code: string;
  description: string;
  /** Default severity, for documentation and ranking tools. */
  severity: Severity;
  /** True when the rule can emit a diff. */
  fixable: boolean;
  /** Which inputs the rule reads. Used to run log and repo rules in separate streaming phases. */
  inputs: RuleInput[];
}

export interface RuleFixture {
  name: string;
  /** Repository files by path. */
  files: Record<string, string>;
  /** Raw build log, normalized by the test harness. */
  log?: string;
  expect: 'finding' | 'clean';
  /** When true: the finding must carry patches, and applying them must make the rule pass. */
  fixable?: boolean;
}

export interface RuleFinding {
  category?: DiagnosticCategory;
  severity: Severity;
  confidence: Confidence;
  title: string;
  summary: string;
  evidence: Array<Omit<EvidenceItem, 'id'>>;
  recommendedAction: string;
  patches?: RulePatch[];
  /** Commands that complete the fix. */
  commands?: string[];
  /** Commands that only check the result. */
  checkCommands?: string[];
}

export interface Rule {
  meta: RuleMeta;
  /** Input fixtures. A shared test runs every fixture of every registered rule. */
  fixtures: RuleFixture[];
  check(ctx: RuleContext): RuleFinding[];
}
