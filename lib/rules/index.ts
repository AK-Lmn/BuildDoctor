/**
 * Rule registry and runner. The single entry point for deterministic diagnostics.
 *
 *   runRules(ctx)                -> findings from every rule
 *   runRules(ctx, { only: 'log' }) / { only: 'repo' } -> one phase, so streaming can emit them separately
 */

import type { DeterministicFinding, Severity } from '../types';
import { LIMITS } from '../config';
import type { Rule, RuleContext, RuleInput } from './types';
import lockfileConflict from './lockfile-conflict';
import packageManagerMismatch from './package-manager-mismatch';
import missingBuildScript from './missing-build-script';
import malformedPackageJson from './malformed-package-json';
import duplicateDependencies from './duplicate-dependencies';
import nodeVersionMismatch from './node-version-mismatch';
import ciNodeVersion from './ci-node-version';
import { LOG_RULES } from './log-signals';

export const REPO_RULES: Rule[] = [
  lockfileConflict,
  packageManagerMismatch,
  missingBuildScript,
  malformedPackageJson,
  duplicateDependencies,
  nodeVersionMismatch,
  ciNodeVersion,
];

export const ALL_RULES: Rule[] = [...REPO_RULES, ...LOG_RULES];

export interface RunRulesOptions {
  rules?: Rule[];
  only?: RuleInput;
  /** Cap on returned findings after ranking. Defaults to LIMITS.FINDINGS_MAX. */
  max?: number;
}

export interface RunRulesResult {
  findings: DeterministicFinding[];
  /** Rules that threw. A failing rule never prevents the others from running. */
  errors: Array<{ ruleId: string; message: string }>;
  /** Rules that were evaluated. Rules skipped for lack of input do not count. */
  rulesRun: number;
}

const SEVERITY_WEIGHT: Record<Severity, number> = { critical: 4, high: 3, medium: 2, low: 1 };
const CONFIDENCE_WEIGHT: Record<string, number> = { high: 3, medium: 2, low: 1 };

export function rankFindings(findings: DeterministicFinding[]): DeterministicFinding[] {
  const score = (f: DeterministicFinding) => SEVERITY_WEIGHT[f.severity] * 2 + CONFIDENCE_WEIGHT[f.confidence];
  return [...findings].sort((a, b) => score(b) - score(a));
}

export function runRules(ctx: RuleContext, options: RunRulesOptions = {}): RunRulesResult {
  const rules = (options.rules ?? ALL_RULES).filter(rule => !options.only || rule.meta.inputs.includes(options.only));
  const findings: DeterministicFinding[] = [];
  const errors: RunRulesResult['errors'] = [];
  let rulesRun = 0;

  for (const rule of rules) {
    // Repo rules need files; log rules need a log. Skipping avoids pointless work.
    if (rule.meta.inputs.includes('repo') && !rule.meta.inputs.includes('log') && ctx.files.length === 0) continue;
    if (rule.meta.inputs.includes('log') && !rule.meta.inputs.includes('repo') && !ctx.log?.matchedSignals.length) continue;

    rulesRun++;
    try {
      rule.check(ctx).forEach((raw, index) => {
        const id = index === 0 ? `det-${rule.meta.id}` : `det-${rule.meta.id}-${index + 1}`;
        findings.push({
          id,
          ruleId: rule.meta.id,
          category: raw.category ?? rule.meta.category,
          severity: raw.severity,
          confidence: raw.confidence,
          title: raw.title,
          summary: raw.summary,
          evidence: raw.evidence.map((ev, evIndex) => ({ ...ev, id: `ev-${rule.meta.id}-${index + 1}-${evIndex + 1}` })),
          recommendedAction: raw.recommendedAction,
          ...(raw.patches?.length ? { patches: raw.patches } : {}),
          ...(raw.commands?.length ? { commands: raw.commands } : {}),
          ...(raw.checkCommands?.length ? { checkCommands: raw.checkCommands } : {}),
        });
      });
    } catch (err) {
      errors.push({ ruleId: rule.meta.id, message: (err as Error).message });
    }
  }

  return { findings: rankFindings(findings).slice(0, options.max ?? LIMITS.FINDINGS_MAX), errors, rulesRun };
}
