/**
 * Build-log rules. One rule per diagnostic category, declared from a spec table so each category
 * keeps its own id, metadata, severity, fixture and (where deterministic) copy-paste commands.
 *
 * Log evidence alone cannot prove a file edit, so these rules never emit diffs. Only repository
 * rules can do that. Anything a log rule cannot fix is left for AI enrichment.
 */

import { defineRule } from './define';
import { runCommand } from './util';
import type { Rule, RuleFinding } from './types';
import type { DiagnosticCategory, DiagnosticSignal, Severity } from '../types';

interface LogRuleSpec {
  id: string;
  category: DiagnosticCategory;
  severity: Severity;
  title: string;
  action: string;
  /** A log line the category pattern is known to match. */
  sample: string;
  commands?: (packageManager: string | undefined) => string[];
}

const SPECS: LogRuleSpec[] = [
  { id: 'log-module-not-found', category: 'MODULE_NOT_FOUND', severity: 'critical', title: 'Module not found error', sample: "Module not found: Can't resolve '@/components/Header'", action: 'Verify the import path exists in the repository, check filename casing, and confirm the module is installed.' },
  { id: 'log-peer-dependency', category: 'PEER_DEPENDENCY_CONFLICT', severity: 'high', title: 'Peer dependency conflict', sample: 'npm ERR! code ERESOLVE', action: 'Review conflicting peer dependency requirements and align package versions.' },
  { id: 'log-typescript-error', category: 'TYPESCRIPT_ERROR', severity: 'high', title: 'TypeScript compilation error', sample: "src/app/page.tsx(12,25): error TS2339: Property 'title' does not exist", action: 'Fix TypeScript errors reported in the log. Run `npx tsc --noEmit` locally.', commands: () => ['npx tsc --noEmit'] },
  { id: 'log-eslint-error', category: 'ESLINT_ERROR', severity: 'medium', title: 'ESLint error blocking build', sample: 'Error: ESLint found problems in 3 files', action: 'Fix ESLint errors. Run `npm run lint` locally to see all issues.', commands: pm => [runCommand(pm, 'lint')] },
  { id: 'log-lockfile', category: 'LOCKFILE_CONFLICT', severity: 'high', title: 'Lockfile conflict', sample: 'npm ERR! package-lock.json is out of sync with package.json', action: 'Remove conflicting lockfiles and regenerate with a single package manager.' },
  { id: 'log-node-version', category: 'NODE_VERSION_MISMATCH', severity: 'high', title: 'Node.js version mismatch', sample: 'Unsupported required node >=20 but running 18', action: 'Ensure the Node.js version in your CI/CD environment matches your engines requirement.' },
  { id: 'log-missing-env', category: 'MISSING_ENVIRONMENT_VARIABLE', severity: 'high', title: 'Missing environment variable', sample: 'Error: process.env.API_BASE_URL is undefined', action: 'Add required environment variables to your deployment platform.' },
  { id: 'log-vercel-timeout', category: 'VERCEL_FUNCTION_TIMEOUT', severity: 'critical', title: 'Vercel function timeout', sample: 'Error: FUNCTION_INVOCATION_TIMEOUT', action: "Optimize the serverless function to complete within Vercel's timeout limit, or increase maxDuration." },
  { id: 'log-vercel-payload', category: 'VERCEL_PAYLOAD_LIMIT', severity: 'medium', title: 'Vercel payload size exceeded', sample: 'FUNCTION_PAYLOAD_TOO_LARGE', action: 'Review the log for more details and address the root cause.' },
  { id: 'log-out-of-memory', category: 'OUT_OF_MEMORY', severity: 'critical', title: 'Out of memory error', sample: 'FATAL ERROR: JavaScript heap out of memory', action: 'Increase the Node.js heap size with NODE_OPTIONS="--max-old-space-size=4096" or optimize memory usage.', commands: pm => [`NODE_OPTIONS=--max-old-space-size=4096 ${runCommand(pm, 'build')}`] },
  { id: 'log-network', category: 'NETWORK_OR_REGISTRY_FAILURE', severity: 'high', title: 'Network or registry failure', sample: 'npm ERR! code ETIMEDOUT', action: 'Check registry connectivity, retry the build, or use a local cache.' },
  { id: 'log-server-client-boundary', category: 'NEXT_SERVER_CLIENT_BOUNDARY', severity: 'medium', title: 'Next.js server/client boundary violation', sample: 'You are importing a Client Component into a Server module', action: 'Add "use client" directive to client components or move server-only imports to server components.' },
  { id: 'log-hydration', category: 'HYDRATION_WARNING', severity: 'medium', title: 'React hydration mismatch', sample: 'Hydration failed because the initial UI does not match', action: 'Ensure server and client render identical HTML. Avoid browser-only APIs in initial render.' },
  { id: 'log-rate-limit', category: 'RATE_LIMIT', severity: 'medium', title: 'Rate limit hit', sample: 'API rate limit exceeded', action: 'Wait for rate limit reset or authenticate your package manager requests.' },
  { id: 'log-permission', category: 'PERMISSION_ERROR', severity: 'medium', title: 'Permission denied', sample: "EACCES: permission denied, mkdir '/usr/lib'", action: 'Check file permissions and ensure the build user has necessary access.' },
  { id: 'log-invalid-script', category: 'INVALID_PACKAGE_SCRIPT', severity: 'medium', title: '', sample: 'npm ERR! code ELIFECYCLE', action: 'Review the build log for more details and address the root cause.' },
  { id: 'log-next-static-export', category: 'NEXT_STATIC_EXPORT_ERROR', severity: 'medium', title: '', sample: 'getStaticProps is not supported with the pages router export', action: 'Review the build log for more details and address the root cause.' },
  { id: 'log-next-config', category: 'NEXT_CONFIG_ERROR', severity: 'medium', title: '', sample: 'Invalid next.config.js options detected', action: 'Review the build log for more details and address the root cause.' },
  { id: 'log-vite-config', category: 'VITE_CONFIG_ERROR', severity: 'medium', title: '', sample: 'failed to load config from vite.config.ts', action: 'Review the build log for more details and address the root cause.' },
  { id: 'log-deprecated', category: 'DEPRECATED_PACKAGE', severity: 'medium', title: '', sample: 'npm warn deprecated inflight@1.0.6', action: 'Review the build log for more details and address the root cause.' },
];

const COVERED = new Set<DiagnosticCategory>(SPECS.map(s => s.category));
/** The root package.json is the only authority on a missing build script (see missing-build-script). */
const REPO_ONLY = new Set<DiagnosticCategory>(['BUILD_SCRIPT_MISSING']);

function findingFor(
  category: DiagnosticCategory,
  signals: DiagnosticSignal[],
  spec: Pick<LogRuleSpec, 'severity' | 'title' | 'action'> | undefined,
  packageManager: string | undefined,
  commands: LogRuleSpec['commands']
): RuleFinding {
  // The last occurrence is closest to the failure.
  const primary = signals[signals.length - 1];
  return {
    category,
    severity: spec?.severity ?? 'medium',
    confidence: signals.length >= 2 ? 'high' : 'medium',
    title: spec?.title || `${category}: ${primary.excerpt.slice(0, 80)}`,
    summary: `Detected ${signals.length} occurrence(s) of ${category} pattern in build log.`,
    evidence: signals.slice(-3).map(s => ({
      source: 'build-log' as const,
      lineStart: s.lineNumber,
      lineEnd: s.lineNumber,
      excerpt: s.excerpt,
      explanation: `Matched pattern: ${s.pattern}`,
    })),
    recommendedAction: spec?.action ?? 'Review the build log for more details and address the root cause.',
    commands: commands?.(packageManager),
  };
}

const specRules: Rule[] = SPECS.map(spec =>
  defineRule({
    id: spec.id,
    category: spec.category,
    description: `Detects ${spec.category} signals in a normalized build log.`,
    severity: spec.severity,
    inputs: ['log'],
    fixtures: [
      { name: 'matching log line', expect: 'finding', files: {}, log: spec.sample },
      { name: 'unrelated log', expect: 'clean', files: {}, log: 'Build completed successfully in 12s' },
    ],
    check({ log, snapshot }) {
      const signals = log?.matchedSignals.filter(s => s.category === spec.category) ?? [];
      if (signals.length === 0) return [];
      return [findingFor(spec.category, signals, spec, snapshot.packageManager, spec.commands)];
    },
  })
);

/** Catch-all for log categories without a dedicated rule, so new patterns still surface. */
const catchAll = defineRule({
  id: 'log-other',
  category: 'UNKNOWN',
  description: 'Reports build-log signals whose category has no dedicated rule.',
  severity: 'medium',
  inputs: ['log'],
  fixtures: [{ name: 'clean log', expect: 'clean', files: {}, log: 'Build completed successfully in 12s' }],
  check({ log, snapshot }) {
    const byCategory = new Map<DiagnosticCategory, DiagnosticSignal[]>();
    for (const s of log?.matchedSignals ?? []) {
      if (COVERED.has(s.category) || REPO_ONLY.has(s.category)) continue;
      byCategory.set(s.category, [...(byCategory.get(s.category) ?? []), s]);
    }
    return [...byCategory].map(([category, signals]) => findingFor(category, signals, undefined, snapshot.packageManager, undefined));
  },
});

export const LOG_RULES: Rule[] = [...specRules, catchAll];
