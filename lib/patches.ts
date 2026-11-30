/**
 * Patch policy: deterministic rules own patches. AI may only add clearly-labeled,
 * unverified suggestions when there is no repository for a rule to inspect.
 */

import { AI_PATCH_LABEL, type DeterministicFinding, type RulePatch, type SuggestedPatch } from './types';
import { LIMITS } from './config';

const clip = (value: string, max = 2000) => (value.length > max ? value.slice(0, max - 1) + '…' : value);

function hunkText(patch: RulePatch, prefix: '-' | '+'): string {
  return patch.hunks.flatMap(h => h.lines.filter(l => l[0] === prefix).map(l => l.slice(1))).join('\n');
}

export function ruleToSuggestedPatch(ruleId: string | undefined, patch: RulePatch): SuggestedPatch {
  const before = hunkText(patch, '-');
  const after = patch.op === 'delete' ? `(delete ${patch.file})` : hunkText(patch, '+');
  return {
    file: patch.file,
    rationale: patch.description.slice(0, 1000),
    before: before ? clip(before) : undefined,
    after: clip(after),
    confidence: patch.confidence,
    source: 'rule',
    ruleId,
    op: patch.op,
    diff: patch.diff,
  };
}

/** Collects every rule patch, de-duplicated (several rules can propose the same lockfile deletion). */
export function toSuggestedPatches(findings: DeterministicFinding[]): SuggestedPatch[] {
  const seen = new Set<string>();
  const out: SuggestedPatch[] = [];
  for (const finding of findings) {
    for (const patch of finding.patches ?? []) {
      const key = `${patch.op}:${patch.file}:${patch.diff}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(ruleToSuggestedPatch(finding.ruleId, patch));
    }
  }
  return out.slice(0, LIMITS.PATCHES_MAX);
}

export function labelAiPatches(patches: Array<Omit<SuggestedPatch, 'source' | 'label'>>): SuggestedPatch[] {
  return patches.map(patch => ({ ...patch, source: 'ai' as const, label: AI_PATCH_LABEL }));
}
