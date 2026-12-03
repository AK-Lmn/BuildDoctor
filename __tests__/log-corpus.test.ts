import { describe, expect, it } from 'vitest';
import { normalizeBuildLog } from '@/lib/log-normalizer';
import { runRules } from '@/lib/rules';
import type { DiagnosticCategory } from '@/lib/types';

/**
 * A corpus of CI output, written to match the real formats of npm, pnpm, yarn, tsc, ESLint, Next.js, Vite
 * and Vercel. Each case states exactly which categories the log rules may report, so a pattern that is too
 * broad (a number that looks like a status code, the word "deprecated" in a passing build) fails here.
 */
interface Case {
  name: string;
  log: string;
  /** The exact set of categories the log rules must report. */
  expect: DiagnosticCategory[];
  /** Text the finding's summary must contain, keyed by category. */
  summary?: Partial<Record<DiagnosticCategory, string[]>>;
}

const CASES: Case[] = [
  {
    name: 'Next.js module not found',
    log: ['> next build', '   ▲ Next.js 15.1.0', '   Creating an optimized production build ...', 'Failed to compile.', '', './app/page.tsx', "Module not found: Can't resolve '@/components/layout/Header'", '', 'https://nextjs.org/docs/messages/module-not-found', '', '> Build failed because of webpack errors', 'npm error Lifecycle script `build` failed with error:', 'npm error code 1'].join('\n'),
    expect: ['MODULE_NOT_FOUND'],
    summary: { MODULE_NOT_FOUND: ['@/components/layout/Header'] },
  },
  {
    name: 'tsc with two files',
    log: ['> tsc --noEmit', "src/app/page.tsx(12,25): error TS2339: Property 'title' does not exist on type 'PageProps'.", "src/lib/api.ts(7,10): error TS2305: Module './types' has no exported member 'Api'.", 'Found 2 errors in 2 files.', 'npm error Lifecycle script `typecheck` failed with error:'].join('\n'),
    expect: ['TYPESCRIPT_ERROR'],
    summary: { TYPESCRIPT_ERROR: ['2 TypeScript errors', 'TS2339', 'src/app/page.tsx'] },
  },
  {
    name: 'Next.js type error',
    log: ['Failed to compile.', '', './src/app/page.tsx:12:25', "Type error: Property 'title' does not exist on type 'PageProps'.", '', '  10 | export default function Page({ params }: PageProps) {'].join('\n'),
    expect: ['TYPESCRIPT_ERROR'],
    summary: { TYPESCRIPT_ERROR: ["Property 'title' does not exist"] },
  },
  {
    name: 'npm ERESOLVE',
    log: ['npm error code ERESOLVE', 'npm error ERESOLVE unable to resolve dependency tree', 'npm error', 'npm error While resolving: my-app@1.0.0', 'npm error Found: react@18.2.0', 'npm error node_modules/react', 'npm error   react@"^18.2.0" from the root project', 'npm error', 'npm error Could not resolve dependency:', 'npm error peer react@"^17.0.0" from some-library@2.0.0', 'npm error Fix the upstream dependency conflict, or retry', 'npm error this command with --force or --legacy-peer-deps'].join('\n'),
    expect: ['PEER_DEPENDENCY_CONFLICT'],
    summary: { PEER_DEPENDENCY_CONFLICT: ['react@18.2.0', 'some-library@2.0.0'] },
  },
  {
    name: 'npm ci out of sync',
    log: ['Run npm ci', 'npm error code EUSAGE', 'npm error', 'npm error `npm ci` can only install packages when your package.json and package-lock.json or npm-shrinkwrap.json are in sync. Please update your lock file with `npm install` before continuing.', 'npm error', "npm error Invalid: lock file's react@18.2.0 does not satisfy react@^17.0.0"].join('\n'),
    expect: ['LOCKFILE_CONFLICT'],
    summary: { LOCKFILE_CONFLICT: ['package-lock.json', 'out of sync'] },
  },
  {
    name: 'pnpm outdated lockfile',
    log: [' ERR_PNPM_OUTDATED_LOCKFILE  Cannot install with "frozen-lockfile" because pnpm-lock.yaml is not up to date with package.json', '', 'Note that in CI environments this setting is true by default.'].join('\n'),
    expect: ['LOCKFILE_CONFLICT'],
    summary: { LOCKFILE_CONFLICT: ['pnpm-lock.yaml'] },
  },
  {
    name: 'yarn engine mismatch',
    log: ['error next@15.0.0: The engine "node" is incompatible with this module. Expected version ">=18.18.0". Got "16.20.2"', 'error Found incompatible module.'].join('\n'),
    expect: ['NODE_VERSION_MISMATCH'],
    summary: { NODE_VERSION_MISMATCH: ['>=18.18.0', '16.20.2'] },
  },
  {
    name: 'vite requires newer Node',
    log: ['You are using Node.js 18.12.0. Vite requires Node.js version 20.19+ or 22.12+. Please upgrade your Node.js version.'].join('\n'),
    expect: ['NODE_VERSION_MISMATCH'],
  },
  {
    name: 'missing environment variables',
    log: ['> next build', 'Error: process.env.API_BASE_URL is undefined', '    at processUrl (src/lib/api.ts:23:15)', 'Error: Environment variable DATABASE_URL is not set'].join('\n'),
    expect: ['MISSING_ENVIRONMENT_VARIABLE'],
    summary: { MISSING_ENVIRONMENT_VARIABLE: ['API_BASE_URL', 'DATABASE_URL'] },
  },
  {
    name: 'out of memory',
    log: ['<--- Last few GCs --->', '[1234:0x5a] 52013 ms: Mark-Compact 4041.2 (4101.0) -> 4040.8 (4101.5) MB', '', 'FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory', ' 1: 0xb7a940 node::Abort()'].join('\n'),
    expect: ['OUT_OF_MEMORY'],
  },
  {
    name: 'eslint failure',
    log: ['./src/app/page.tsx', "12:7  Error: 'foo' is assigned a value but never used.  @typescript-eslint/no-unused-vars", '15:3  Warning: Unexpected console statement.  no-console', '', '✖ 3 problems (2 errors, 1 warning)'].join('\n'),
    expect: ['ESLINT_ERROR'],
    summary: { ESLINT_ERROR: ['2 errors'] },
  },
  {
    name: 'vercel function timeout',
    log: ['[GET] /api/process', 'Task timed out after 10.00 seconds', 'Duration: 10000 ms  Memory Used: 142 MB'].join('\n'),
    expect: ['VERCEL_FUNCTION_TIMEOUT'],
    summary: { VERCEL_FUNCTION_TIMEOUT: ['10'] },
  },
  {
    name: 'network reset while installing',
    log: ['npm error code ECONNRESET', 'npm error syscall read', 'npm error errno ECONNRESET', 'npm error network aborted', 'npm error network This is a problem related to network connectivity.'].join('\n'),
    expect: ['NETWORK_OR_REGISTRY_FAILURE'],
    summary: { NETWORK_OR_REGISTRY_FAILURE: ['ECONNRESET'] },
  },
  {
    name: 'yarn DNS failure',
    log: ['error An unexpected error occurred: "https://registry.yarnpkg.com/react/-/react-18.2.0.tgz: getaddrinfo ENOTFOUND registry.yarnpkg.com".'].join('\n'),
    expect: ['NETWORK_OR_REGISTRY_FAILURE'],
    summary: { NETWORK_OR_REGISTRY_FAILURE: ['ENOTFOUND'] },
  },
  {
    name: 'missing package.json is a file problem, not a module problem',
    log: ["npm error code ENOENT", "npm error syscall open", "npm error path /home/runner/work/app/app/package.json", "npm error errno -2", "npm error enoent Could not read package.json: Error: ENOENT: no such file or directory, open '/home/runner/work/app/app/package.json'"].join('\n'),
    expect: ['FILE_NOT_FOUND'],
    summary: { FILE_NOT_FOUND: ['/home/runner/work/app/app/package.json'] },
  },
  {
    name: 'missing build script is left to the repository rule',
    log: ['npm error Missing script: "build"', 'npm error', 'npm error To see a list of scripts, run:', 'npm error   npm run'].join('\n'),
    expect: [],
  },
  {
    name: 'real registry rate limit',
    log: ['npm error code E429', 'npm error 429 Too Many Requests - GET https://registry.npmjs.org/left-pad', 'npm error A complete log of this run can be found in: /home/runner/.npm/_logs/debug.log'].join('\n'),
    expect: ['RATE_LIMIT'],
  },
  {
    name: 'GitHub API rate limit',
    log: ['HttpError: API rate limit exceeded for 203.0.113.9. (But here is the good news: Authenticated requests get a higher rate limit.)'].join('\n'),
    expect: ['RATE_LIMIT'],
  },
  {
    name: 'permission denied',
    log: ["npm error code EACCES", "npm error syscall mkdir", "npm error path /usr/local/lib/node_modules/pnpm", "npm error errno -13", "npm error Error: EACCES: permission denied, mkdir '/usr/local/lib/node_modules/pnpm'"].join('\n'),
    expect: ['PERMISSION_ERROR'],
    summary: { PERMISSION_ERROR: ['/usr/local/lib/node_modules/pnpm'] },
  },
  {
    name: 'React hydration failure',
    log: ['Error: Hydration failed because the server rendered HTML didn\'t match the client.', 'Warning: Text content did not match. Server: "12:00" Client: "12:01"'].join('\n'),
    expect: ['HYDRATION_WARNING'],
  },
  {
    name: 'vite cannot resolve an import',
    log: ['vite v5.4.0 building for production...', 'transforming (3) src/main.tsx', 'error during build:', 'Could not resolve "./components/Foo" from "src/main.tsx"', '    at viteWarn (file:///app/node_modules/vite/dist/node/chunks/dep.js:1:1)'].join('\n'),
    expect: ['MODULE_NOT_FOUND'],
    summary: { MODULE_NOT_FOUND: ['./components/Foo'] },
  },
  {
    name: 'vite config fails to load',
    log: ['failed to load config from /home/runner/work/app/app/vite.config.ts', 'error during build:', 'SyntaxError: Unexpected token'].join('\n'),
    expect: ['VITE_CONFIG_ERROR'],
  },
  {
    name: 'next client component boundary',
    log: ["You're importing a component that needs useState. This React hook only works in a client component. To fix, mark the file (or its parent) with the \"use client\" directive."].join('\n'),
    expect: ['NEXT_SERVER_CLIENT_BOUNDARY'],
    summary: { NEXT_SERVER_CLIENT_BOUNDARY: ['useState'] },
  },
  {
    name: 'successful build with deprecation warnings only',
    log: ['npm warn deprecated inflight@1.0.6: This module is not supported, and leaks memory.', 'npm warn deprecated glob@7.2.3: Glob versions prior to v9 are no longer supported', 'added 1429 packages, and audited 1430 packages in 21s', '429 packages are looking for funding', '✓ Compiled successfully in 4.2s'].join('\n'),
    expect: ['DEPRECATED_PACKAGE'],
    summary: { DEPRECATED_PACKAGE: ['inflight@1.0.6', 'glob@7.2.3'] },
  },
  {
    name: 'clean log where numbers and words only look like trouble',
    log: ['> next build', 'Linting and checking validity of types ...', '✔ No ESLint warnings or errors', '✓ Compiled successfully in 429ms', 'Collecting page data ...', 'Generating static pages (12/12)', 'Route (app)    Size    First Load JS', '┌ ○ /           1.21 kB     105 kB'].join('\n'),
    expect: [],
  },
];

function run(log: string) {
  const normalized = normalizeBuildLog(log);
  return runRules({ files: [], log: normalized, snapshot: {} }, { only: 'log', max: Infinity }).findings;
}

describe('log rules against a corpus of CI output', () => {
  it.each(CASES.map(c => [c.name, c] as const))('%s', (_name, c) => {
    const findings = run(c.log);
    expect([...new Set(findings.map(f => f.category))].sort()).toEqual([...c.expect].sort());
    for (const [category, needles] of Object.entries(c.summary ?? {})) {
      const finding = findings.find(f => f.category === category)!;
      for (const needle of needles ?? []) expect(finding.summary, `${category} summary`).toContain(needle);
    }
  });

  it('drops deprecation warnings from the issues once a real failure is found', () => {
    const log = ['npm warn deprecated inflight@1.0.6: This module is not supported', "Module not found: Can't resolve '@/x'"].join('\n');
    expect(run(log).map(f => f.category)).toEqual(['MODULE_NOT_FOUND']);
  });

  it('offers `tsc` and `lint` as ways to check, not as the fix', () => {
    const ts = run("src/a.ts(1,1): error TS2339: nope").find(f => f.category === 'TYPESCRIPT_ERROR')!;
    expect(ts.checkCommands).toEqual(['npx tsc --noEmit']);
    expect(ts.commands).toBeUndefined();
    const lint = run('✖ 3 problems (2 errors, 1 warning)').find(f => f.category === 'ESLINT_ERROR')!;
    expect(lint.checkCommands).toEqual(['npm run lint']);
    expect(lint.commands).toBeUndefined();
  });

  it('keeps the memory flag as a command, because running the build with it is the workaround', () => {
    const oom = run('FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory').find(f => f.category === 'OUT_OF_MEMORY')!;
    expect(oom.commands?.[0]).toContain('--max-old-space-size');
  });

  it('never writes the generic "Detected N occurrence(s)" summary', () => {
    for (const c of CASES) for (const f of run(c.log)) expect(f.summary).not.toMatch(/Detected \d+ occurrence/);
  });

  it('reports a script failure only when nothing more specific explains it', () => {
    const only = run('npm error code ELIFECYCLE\nnpm error Lifecycle script `build` failed with error:');
    expect(only.map(f => f.category)).toEqual(['INVALID_PACKAGE_SCRIPT']);
    const withCause = run("Module not found: Can't resolve 'x'\nnpm error code ELIFECYCLE");
    expect(withCause.map(f => f.category)).toEqual(['MODULE_NOT_FOUND']);
  });
});
