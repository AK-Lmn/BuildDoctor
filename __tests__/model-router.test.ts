import { afterEach, describe, expect, it } from 'vitest';
import { routeModel } from '@/lib/model-router';
import { normalizeBuildLog } from '@/lib/log-normalizer';
import { detectProject } from '@/lib/detect-project';
import { runDeterministicDiagnostics } from '@/lib/diagnostics';
import type { GitHubFile } from '@/lib/github/client';

const file = (path: string, content: string): GitHubFile => ({ path, content, size: content.length });

function route(rawLog: string | undefined, files: GitHubFile[] = []) {
  const log = rawLog ? normalizeBuildLog(rawLog) : null;
  const snapshot = files.length ? detectProject(files, 'x') : null;
  const findings = runDeterministicDiagnostics(log, files, snapshot ?? {});
  return routeModel({ log, snapshot, findings });
}

const monorepo = [
  file('package.json', JSON.stringify({ name: 'root', workspaces: ['packages/*'], scripts: { build: 'turbo build' } })),
  file('packages/ui/package.json', JSON.stringify({ name: '@acme/ui' })),
  file('packages/web/package.json', JSON.stringify({ name: '@acme/web' })),
];

describe('model router: cheap model by default, reasoning model only when the failure is genuinely hard', () => {
  afterEach(() => { delete process.env.GEMINI_FAST_MODEL; delete process.env.GEMINI_REASONING_MODEL; });

  it('routes ordinary failures to the fast model', () => {
    expect(route("Module not found: Can't resolve '@/x'")).toMatchObject({ tier: 'fast', model: 'gemini-3.5-flash' });
    expect(route('src/a.ts(1,1): error TS2339: nope')).toMatchObject({ tier: 'fast' });
  });

  it('routes a single peer-dependency conflict in a plain repo to the fast model', () => {
    expect(route('npm ERR! code ERESOLVE', [file('package.json', '{"name":"app","scripts":{"build":"b"}}')]).tier).toBe('fast');
  });

  it('routes a cyclic dependency deadlock across workspace packages to the reasoning model', () => {
    const decision = route('npm ERR! code ERESOLVE\nError: Circular dependency detected between workspace packages @acme/ui and @acme/web', monorepo);
    expect(decision).toMatchObject({ tier: 'reasoning', model: 'gemini-2.5-pro' });
    expect(decision.reason).toMatch(/cyclic|deadlock/i);
  });

  it('does not escalate a cycle mention when there is no multi-package context', () => {
    expect(route('Warning: circular dependency between ./a.js -> ./b.js', [file('package.json', '{"name":"app","scripts":{"build":"b"}}')]).tier).toBe('fast');
  });

  it('routes colliding Next.js bundler failures to the reasoning model', () => {
    const files = [file('package.json', JSON.stringify({ name: 'a', scripts: { build: 'next build' }, dependencies: { next: '15' } })), file('next.config.ts', 'export default {}')];
    const log = [
      "Module not found: Can't resolve 'fs'",
      "You're importing a component that needs useState. This React hook only works in a client component.",
      'Invalid next.config.js options detected',
    ].join('\n');
    const decision = route(log, files);
    expect(decision.tier).toBe('reasoning');
    expect(decision.reason).toMatch(/bundler/i);
  });

  it('routes Vite plugin/alias collisions to the reasoning model', () => {
    const files = [file('package.json', JSON.stringify({ name: 'a', scripts: { build: 'vite build' }, dependencies: { react: '19' } })), file('vite.config.ts', 'export default {}')];
    expect(route('failed to load config from vite.config.ts\nError: Conflicting resolve.alias entries', files).tier).toBe('reasoning');
  });

  it('honors model overrides from the environment', () => {
    process.env.GEMINI_FAST_MODEL = 'gemini-2.5-flash';
    process.env.GEMINI_REASONING_MODEL = 'gemini-2.5-pro-custom';
    expect(route('error TS2339: x').model).toBe('gemini-2.5-flash');
    const hard = route('Error: circular dependency between workspace packages', monorepo);
    expect(hard.model).toBe('gemini-2.5-pro-custom');
  });
});
