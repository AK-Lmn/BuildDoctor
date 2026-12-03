/**
 * Build-log rules. One rule per diagnostic category, declared from a spec table so each category
 * keeps its own id, metadata, severity, fixture and (where deterministic) copy-paste commands.
 *
 * Classification happens in lib/log-normalizer.ts (the patterns). These rules turn the matched lines
 * into a specific summary: the module that failed to resolve, the first TypeScript error, the two
 * packages in conflict. Log evidence alone cannot prove a file edit, so these rules never emit diffs.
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
  /** Builds a summary from the matched lines. Return undefined to fall back to the first matched line. */
  summarize?: (excerpts: string[]) => string | undefined;
  /** Commands that complete a fix or apply a workaround. */
  commands?: (packageManager: string | undefined) => string[];
  /** Commands that only reproduce or check the problem locally. */
  checks?: (packageManager: string | undefined) => string[];
  /** Skip when another category already explains the failure (a script failing is only a symptom). */
  symptomOnly?: boolean;
}

const unique = (list: string[]) => [...new Set(list)];
const matches = (excerpts: string[], re: RegExp, group = 1) =>
  unique(excerpts.flatMap(line => [...line.matchAll(new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g'))].map(m => m[group]).filter(Boolean)));
const first = (excerpts: string[], re: RegExp) => excerpts.map(line => re.exec(line)).find(Boolean) ?? undefined;
const list = (items: string[], max = 3) => (items.length > max ? `${items.slice(0, max).join(', ')} and ${items.length - max} more` : items.join(', '));
const plural = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`;

const SPECS: LogRuleSpec[] = [
  {
    id: 'log-module-not-found', category: 'MODULE_NOT_FOUND', severity: 'critical', title: 'Module not found',
    sample: "Module not found: Can't resolve '@/components/Header'",
    action: 'Verify the import path exists in the repository, check filename casing, and confirm the module is installed.',
    summarize: lines => {
      const names = matches(lines, /(?:Can't resolve|Cannot find module|Could not resolve|resolve import|Failed to resolve import)\s+['"]([^'"]+)['"]/i);
      return names.length ? `Cannot resolve ${list(names.map(n => `'${n}'`))}. The import path or the installed package does not match what the build expects.` : undefined;
    },
  },
  {
    id: 'log-file-not-found', category: 'FILE_NOT_FOUND', severity: 'high', title: 'Required file not found',
    sample: "npm error enoent Could not read package.json: Error: ENOENT: no such file or directory, open '/app/package.json'",
    action: 'Check that the file exists at that path in the repository and that the build runs from the right working directory.',
    summarize: lines => {
      const paths = matches(lines, /(?:open|stat|lstat|scandir|access) '([^']+)'/);
      return paths.length ? `A file the build needs is missing: ${list(paths)}. Check the working directory and that the file is committed.` : undefined;
    },
  },
  {
    id: 'log-peer-dependency', category: 'PEER_DEPENDENCY_CONFLICT', severity: 'high', title: 'Peer dependency conflict',
    sample: 'npm error code ERESOLVE',
    action: 'Review conflicting peer dependency requirements and align package versions.',
    summarize: lines => {
      const found = first(lines, /Found: (\S+@\S+)/)?.[1];
      const peer = first(lines, /peer (\S+@"?[^"\s]+"?) from (\S+)/);
      if (found && peer) return `${found} is installed, but ${peer[2]} needs ${peer[1].replace(/"/g, '')}. npm cannot satisfy both (ERESOLVE).`;
      return 'npm could not build a dependency tree that satisfies every peer requirement (ERESOLVE).';
    },
  },
  {
    id: 'log-typescript-error', category: 'TYPESCRIPT_ERROR', severity: 'high', title: 'TypeScript compilation error',
    sample: "src/app/page.tsx(12,25): error TS2339: Property 'title' does not exist",
    action: 'Fix TypeScript errors reported in the log. Run `npx tsc --noEmit` locally.',
    checks: () => ['npx tsc --noEmit'],
    summarize: lines => {
      const errors = lines.map(l => /([^\s(]+)\((\d+),\d+\): error (TS\d{4}): (.*)/.exec(l)).filter(Boolean) as RegExpExecArray[];
      if (errors.length) {
        const [, file, line, code] = errors[0];
        return `${plural(errors.length, 'TypeScript error')}. The first is ${code} in ${file} at line ${line}: ${errors[0][4].slice(0, 160)}`;
      }
      const message = first(lines, /Type error: (.*)/)?.[1];
      return message ? `TypeScript reported a type error: ${message.slice(0, 200)}` : undefined;
    },
  },
  {
    id: 'log-eslint-error', category: 'ESLINT_ERROR', severity: 'medium', title: 'ESLint errors blocking the build',
    sample: '✖ 3 problems (2 errors, 1 warning)',
    action: 'Fix ESLint errors. Run `npm run lint` locally to see all issues.',
    checks: pm => [runCommand(pm, 'lint')],
    summarize: lines => {
      const m = first(lines, /✖ (\d+) problems? \((\d+) errors?, (\d+) warnings?\)/);
      return m ? `ESLint reported ${plural(Number(m[2]), 'error')} and ${plural(Number(m[3]), 'warning')}. Errors fail the build.` : undefined;
    },
  },
  {
    id: 'log-lockfile', category: 'LOCKFILE_CONFLICT', severity: 'high', title: 'Lockfile out of sync',
    sample: '`npm ci` can only install packages when your package.json and package-lock.json are in sync.',
    action: 'Regenerate the lockfile with the package manager your project uses and commit it.',
    summarize: lines => {
      if (lines.some(l => /ERR_PNPM_OUTDATED_LOCKFILE|pnpm-lock/i.test(l))) return 'pnpm refused a frozen install because pnpm-lock.yaml is not up to date with package.json.';
      if (lines.some(l => /npm ci/i.test(l))) return 'npm ci refused to install because package.json and package-lock.json are out of sync.';
      if (lines.some(l => /yarn\.lock/i.test(l))) return 'Yarn would have to change yarn.lock, so a frozen install failed.';
      return undefined;
    },
  },
  {
    id: 'log-node-version', category: 'NODE_VERSION_MISMATCH', severity: 'high', title: 'Node.js version mismatch',
    sample: 'You are using Node.js 18.12.0. Vite requires Node.js version 20.19+ or 22.12+.',
    action: 'Run the build on a Node.js version your dependencies support, and pin it in CI, .nvmrc and package.json engines.',
    summarize: lines => {
      const m = first(lines, /Expected version "([^"]+)"\. Got "([^"]+)"/);
      if (m) return `A dependency expects Node ${m[1]}, but the build ran on ${m[2]}.`;
      const using = first(lines, /You are using Node\.js (\S+?)\./)?.[1];
      return using ? `The build ran on Node.js ${using}, which a tool in the build does not support.` : undefined;
    },
  },
  {
    id: 'log-missing-env', category: 'MISSING_ENVIRONMENT_VARIABLE', severity: 'high', title: 'Missing environment variable',
    sample: 'Error: process.env.API_BASE_URL is undefined',
    action: 'Add the required environment variables to your deployment platform and to CI.',
    summarize: lines => {
      const names = unique([...matches(lines, /process\.env\.([A-Z][A-Z0-9_]*)/), ...matches(lines, /[Ee]nvironment variable[:\s]+["`']?([A-Z][A-Z0-9_]+)/)]);
      return names.length ? `${plural(names.length, 'environment variable')} not set at build time: ${list(names)}.` : undefined;
    },
  },
  {
    id: 'log-vercel-timeout', category: 'VERCEL_FUNCTION_TIMEOUT', severity: 'critical', title: 'Serverless function timeout',
    sample: 'Task timed out after 10.00 seconds',
    action: "Make the function finish within the platform's limit, or raise maxDuration if your plan allows it.",
    summarize: lines => {
      const seconds = first(lines, /after ([\d.]+) seconds/)?.[1];
      return seconds ? `A serverless function ran past its limit and was stopped after ${Number(seconds)} seconds.` : undefined;
    },
  },
  {
    id: 'log-vercel-payload', category: 'VERCEL_PAYLOAD_LIMIT', severity: 'medium', title: 'Response payload too large',
    sample: 'FUNCTION_PAYLOAD_TOO_LARGE',
    action: 'Return less data from the function, or stream or paginate the response.',
  },
  {
    id: 'log-out-of-memory', category: 'OUT_OF_MEMORY', severity: 'critical', title: 'Out of memory',
    sample: 'FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory',
    action: 'Raise the Node.js heap limit for the build, or reduce what it holds in memory.',
    commands: pm => [`NODE_OPTIONS=--max-old-space-size=4096 ${runCommand(pm, 'build')}`],
    summarize: () => 'Node.js ran out of heap memory while building and was stopped.',
  },
  {
    id: 'log-network', category: 'NETWORK_OR_REGISTRY_FAILURE', severity: 'high', title: 'Network or registry failure',
    sample: 'npm error code ECONNRESET',
    action: 'Retry the job. If it keeps failing, check registry status, a proxy, or cache the install step.',
    summarize: lines => {
      const codes = matches(lines, /\b(ETIMEDOUT|ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ESOCKETTIMEDOUT)\b/);
      return codes.length ? `The install could not reach the registry (${list(codes)}). This is usually transient.` : undefined;
    },
  },
  {
    id: 'log-server-client-boundary', category: 'NEXT_SERVER_CLIENT_BOUNDARY', severity: 'medium', title: 'Server/client boundary violation',
    sample: "You're importing a component that needs useState. This React hook only works in a client component.",
    action: 'Add "use client" to the component that uses client-only APIs, or move that code into a client component.',
    summarize: lines => {
      const api = first(lines, /needs (\w+)/)?.[1];
      return api ? `A server component uses ${api}, which only works in a client component. Mark the file with "use client".` : undefined;
    },
  },
  {
    id: 'log-hydration', category: 'HYDRATION_WARNING', severity: 'medium', title: 'React hydration mismatch',
    sample: 'Hydration failed because the server rendered HTML did not match the client.',
    action: 'Make the server and client render the same HTML on first paint. Move browser-only values (time, random, window) into an effect.',
    summarize: () => 'The HTML the server rendered differs from what React rendered in the browser, so hydration failed.',
  },
  {
    id: 'log-rate-limit', category: 'RATE_LIMIT', severity: 'medium', title: 'Rate limit hit',
    sample: 'npm error 429 Too Many Requests - GET https://registry.npmjs.org/left-pad',
    action: 'Authenticate the request, add a cache, or wait for the limit to reset.',
    summarize: lines => (lines.some(l => /registry|npm/i.test(l)) ? 'The package registry rejected requests as rate limited.' : 'A service in the build rejected requests as rate limited.'),
  },
  {
    id: 'log-permission', category: 'PERMISSION_ERROR', severity: 'medium', title: 'Permission denied',
    sample: "Error: EACCES: permission denied, mkdir '/usr/local/lib/node_modules/pnpm'",
    action: 'Run the step as a user that can write there, or install into a directory the build user owns.',
    summarize: lines => {
      const paths = matches(lines, /(?:mkdir|open|unlink|rename|scandir|access) '([^']+)'/);
      return paths.length ? `The build user was denied access to ${list(paths)}.` : undefined;
    },
  },
  {
    id: 'log-invalid-script', category: 'INVALID_PACKAGE_SCRIPT', severity: 'low', title: 'A package script failed', symptomOnly: true,
    sample: 'npm error code ELIFECYCLE',
    action: 'Scroll up in the log to the first error. The script exiting non-zero is the symptom, not the cause.',
    summarize: () => 'A package script exited with an error and nothing more specific was recognized in the log.',
  },
  {
    id: 'log-next-static-export', category: 'NEXT_STATIC_EXPORT_ERROR', severity: 'medium', title: 'Static export error',
    sample: 'getStaticProps is not supported with the pages router export',
    action: 'Check that every page can be exported statically, or remove output: "export" from next.config.',
  },
  {
    id: 'log-next-config', category: 'NEXT_CONFIG_ERROR', severity: 'medium', title: 'Next.js config error',
    sample: 'Invalid next.config.js options detected',
    action: 'Fix the option named in the message, and check it exists in your Next.js version.',
  },
  {
    id: 'log-vite-config', category: 'VITE_CONFIG_ERROR', severity: 'medium', title: 'Vite config error',
    sample: 'failed to load config from /app/vite.config.ts',
    action: 'Fix the syntax or the import that stops vite.config from loading.',
  },
  {
    id: 'log-deprecated', category: 'DEPRECATED_PACKAGE', severity: 'low', title: 'Deprecated packages', symptomOnly: true,
    sample: 'npm warn deprecated inflight@1.0.6: This module is not supported, and leaks memory.',
    action: 'These are warnings, not the cause of a failure. Upgrade the dependency that pulls them in when convenient.',
    summarize: lines => {
      const names = matches(lines, /deprecated\s+(\S+?):/);
      return names.length ? `${plural(names.length, 'deprecated package')}: ${list(names)}. A warning, not a build failure.` : undefined;
    },
  },
];

const COVERED = new Set<DiagnosticCategory>(SPECS.map(s => s.category));
/** The root package.json is the only authority on a missing build script (see missing-build-script). */
const REPO_ONLY = new Set<DiagnosticCategory>(['BUILD_SCRIPT_MISSING']);

function findingFor(
  category: DiagnosticCategory,
  signals: DiagnosticSignal[],
  spec: LogRuleSpec | undefined,
  packageManager: string | undefined
): RuleFinding {
  // The last occurrence is closest to the failure.
  const primary = signals[signals.length - 1];
  const excerpts = signals.map(s => s.excerpt);
  return {
    category,
    severity: spec?.severity ?? 'medium',
    confidence: signals.length >= 2 ? 'high' : 'medium',
    title: spec?.title || `${category}: ${primary.excerpt.slice(0, 80)}`,
    summary: (spec?.summarize?.(excerpts) ?? primary.excerpt).slice(0, 1000),
    evidence: signals.slice(-3).map(s => ({
      source: 'build-log' as const,
      lineStart: s.lineNumber,
      lineEnd: s.lineNumber,
      excerpt: s.excerpt,
      explanation: `Matched pattern: ${s.pattern}`,
    })),
    recommendedAction: spec?.action ?? 'Review the build log for more details and address the root cause.',
    commands: spec?.commands?.(packageManager),
    checkCommands: spec?.checks?.(packageManager),
  };
}

const specRules: Rule[] = SPECS.map(spec =>
  defineRule({
    id: spec.id,
    category: spec.category,
    description: `Detects ${spec.category} in a normalized build log and explains it from the matched lines.`,
    severity: spec.severity,
    inputs: ['log'],
    fixtures: [
      { name: 'matching log line', expect: 'finding', files: {}, log: spec.sample },
      { name: 'unrelated log', expect: 'clean', files: {}, log: 'Build completed successfully in 12s' },
    ],
    check({ log, snapshot }) {
      const signals = log?.matchedSignals.filter(s => s.category === spec.category) ?? [];
      if (signals.length === 0) return [];
      if (spec.symptomOnly && log?.matchedSignals.some(s => s.category !== spec.category && s.category !== 'DEPRECATED_PACKAGE')) return [];
      return [findingFor(spec.category, signals, spec, snapshot.packageManager)];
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
    return [...byCategory].map(([category, signals]) => findingFor(category, signals, undefined, snapshot.packageManager));
  },
});

export const LOG_RULES: Rule[] = [...specRules, catchAll];
