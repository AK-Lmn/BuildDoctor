/**
 * Tiered model routing.
 *
 *  fast       — log classification, ordinary diagnoses, structure repair/validation
 *  reasoning  — only genuinely hard cases:
 *                 1. cyclic dependency deadlocks across multiple workspace packages
 *                 2. colliding Next.js / Vite bundler failures
 */

import { getGeminiModels } from './config';
import type { DeterministicFinding, DiagnosticCategory, NormalizedLog, ProjectSnapshot } from './types';

export type ModelTier = 'fast' | 'reasoning';

export interface RouteDecision {
  tier: ModelTier;
  model: string;
  reason: string;
}

export interface RouteInput {
  log: NormalizedLog | null;
  snapshot: ProjectSnapshot | null;
  findings: DeterministicFinding[];
}

const CYCLE_RE = /(?:circular|cyclic|cycle).{0,60}(?:depend|workspace|package)|(?:depend|workspace|package).{0,60}(?:circular|cyclic|cycle)/i;
const COLLISION_RE = /conflicting\s+(?:app|pages)|turbopack.{0,60}webpack|webpack.{0,60}turbopack|conflicting\s+resolve\.alias|duplicate\s+(?:plugin|loader)|multiple\s+(?:copies|versions)\s+of\s+(?:react|next|vite)/i;

const BUNDLER_CATEGORIES = new Set<DiagnosticCategory>([
  'BUNDLER_ERROR', 'VITE_CONFIG_ERROR', 'NEXT_CONFIG_ERROR', 'NEXT_SERVER_CLIENT_BOUNDARY',
  'NEXT_STATIC_EXPORT_ERROR', 'NEXT_APP_ROUTER_ERROR', 'HYDRATION_WARNING',
]);

function logText(log: NormalizedLog | null): string {
  return log ? log.sections.map(s => s.text).join('\n') : '';
}

export function routeModel({ log, snapshot, findings }: RouteInput): RouteDecision {
  const models = getGeminiModels();
  const text = logText(log);
  const categories = new Set(findings.map(f => f.category));

  const multiPackage = !!snapshot?.isMonorepo && (snapshot.workspacePackages?.length ?? 0) >= 2;
  if (multiPackage && CYCLE_RE.test(text)) {
    return { tier: 'reasoning', model: models.reasoning, reason: 'Cyclic dependency deadlock across multiple workspace packages' };
  }

  const bundlerFramework = /next|vite/i.test(snapshot?.framework ?? '') || /next|vite/i.test(text);
  if (bundlerFramework) {
    // Two different bundler-class failures in one log means the causes interact; one alone does not.
    const distinctBundler = [...categories].filter(c => BUNDLER_CATEGORIES.has(c));
    if (COLLISION_RE.test(text) || distinctBundler.length >= 2) {
      return { tier: 'reasoning', model: models.reasoning, reason: 'Colliding Next.js/Vite bundler failures' };
    }
  }

  return { tier: 'fast', model: models.fast, reason: 'Single-cause failure handled by the fast model' };
}
