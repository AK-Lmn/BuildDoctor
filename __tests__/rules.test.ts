import { describe, expect, it } from 'vitest';
import { ALL_RULES, runRules } from '@/lib/rules';
import type { Rule, RuleContext } from '@/lib/rules/types';
import { applyPatch } from '@/lib/rules/diff';
import { detectProject } from '@/lib/detect-project';
import { normalizeBuildLog } from '@/lib/log-normalizer';
import { runDeterministicDiagnostics } from '@/lib/diagnostics';
import { CATEGORY_TO_CODE } from '@/lib/codes';
import { DeterministicFinding } from '@/lib/types';
import type { GitHubFile } from '@/lib/github/client';

function toFiles(record: Record<string, string>): GitHubFile[] {
  return Object.entries(record).map(([path, content]) => ({ path, content, size: content.length }));
}

function contextFor(files: GitHubFile[], rawLog?: string): RuleContext {
  const snapshot = files.length ? detectProject(files, 'fixture') : {};
  return { files, log: rawLog ? normalizeBuildLog(rawLog) : null, snapshot };
}

describe('rule registry', () => {
  it('has unique ids and complete metadata on every rule', () => {
    const ids = ALL_RULES.map(r => r.meta.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const rule of ALL_RULES) {
      expect(rule.meta.description.length).toBeGreaterThan(10);
      expect(rule.meta.code).toBe(CATEGORY_TO_CODE[rule.meta.category]);
      expect(rule.meta.inputs.length).toBeGreaterThan(0);
      expect(rule.fixtures.length).toBeGreaterThan(0);
    }
  });

  it('ships the named repo rules as isolated files', () => {
    const ids = ALL_RULES.map(r => r.meta.id);
    expect(ids).toEqual(expect.arrayContaining([
      'lockfile-conflict', 'package-manager-mismatch', 'missing-build-script',
      'malformed-package-json', 'duplicate-dependencies', 'node-version-mismatch',
    ]));
  });
});

describe.each(ALL_RULES.map(rule => [rule.meta.id, rule] as [string, Rule]))('rule %s fixtures', (_id, rule) => {
  it.each(rule.fixtures.map(f => [f.name, f] as const))('%s', (_name, fixture) => {
    const ctx = contextFor(toFiles(fixture.files), fixture.log);
    const findings = runRules(ctx, { rules: [rule] }).findings;
    if (fixture.expect === 'clean') {
      expect(findings).toHaveLength(0);
      return;
    }
    expect(findings.length).toBeGreaterThan(0);
    expect(findings[0].ruleId).toBe(rule.meta.id);
    expect(findings[0].category).toBe(rule.meta.category);
    DeterministicFinding.parse(findings[0]);

    const patches = findings.flatMap(f => f.patches ?? []);
    if (fixture.fixable) {
      expect(patches.length).toBeGreaterThan(0);
      // Applying the generated diffs must make the rule pass: the fix is verified, not trusted.
      const fixed = new Map(toFiles(fixture.files).map(f => [f.path, f.content]));
      for (const patch of patches) {
        if (patch.op === 'delete') fixed.delete(patch.file);
        else fixed.set(patch.file, applyPatch(fixed.get(patch.file)!, patch)!);
      }
      const after = [...fixed].map(([path, content]) => ({ path, content, size: content.length }));
      expect(runRules(contextFor(after, fixture.log), { rules: [rule] }).findings).toHaveLength(0);
    } else {
      expect(patches).toHaveLength(0);
    }
  });
});

describe('runRules', () => {
  const boom: Rule = {
    meta: { id: 'boom', category: 'UNKNOWN', code: 'ERR_UNKNOWN', description: 'always throws for isolation test', severity: 'low', fixable: false, inputs: ['repo'] },
    fixtures: [],
    check() { throw new Error('kaboom'); },
  };

  it('isolates a throwing rule so the others still run', () => {
    const files = toFiles({ 'package.json': JSON.stringify({ name: 'x', scripts: { dev: 'next dev' }, dependencies: { next: '1' } }) });
    const result = runRules(contextFor(files), { rules: [boom, ...ALL_RULES] });
    expect(result.errors).toEqual([{ ruleId: 'boom', message: 'kaboom' }]);
    expect(result.findings.some(f => f.ruleId === 'missing-build-script')).toBe(true);
  });

  it('can run only log rules or only repo rules, so streaming can emit them separately', () => {
    const files = toFiles({ 'package.json': JSON.stringify({ name: 'x', scripts: {} }) });
    const log = "Module not found: Can't resolve 'x'";
    const ctx = contextFor(files, log);
    const logOnly = runRules(ctx, { only: 'log' }).findings;
    const repoOnly = runRules(ctx, { only: 'repo' }).findings;
    expect(logOnly.length).toBeGreaterThan(0);
    expect(logOnly.every(f => f.evidence.every(e => e.source === 'build-log'))).toBe(true);
    expect(repoOnly.some(f => f.ruleId === 'missing-build-script')).toBe(true);
    expect(repoOnly.every(f => f.evidence.every(e => e.source !== 'build-log'))).toBe(true);
  });

  it('gives findings stable ids that do not collide across separate runs', () => {
    const ctx = contextFor(toFiles({ 'package.json': '{ bad' }), "Module not found: Can't resolve 'x'");
    const ids = [...runRules(ctx, { only: 'log' }).findings, ...runRules(ctx, { only: 'repo' }).findings].map(f => f.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('keeps runDeterministicDiagnostics as a facade over the same engine', () => {
    const files = toFiles({ 'package.json': JSON.stringify({ name: 'x', scripts: {}, dependencies: { next: '1' } }) });
    const viaFacade = runDeterministicDiagnostics(null, files, detectProject(files, 'x'));
    expect(viaFacade[0].ruleId).toBe('missing-build-script');
  });
});

describe('patch generation on real fixtures', () => {
  it('missing build script on a Next.js project adds "next build" via a package.json diff', () => {
    const pkg = JSON.stringify({ name: 'x', scripts: { dev: 'next dev' }, dependencies: { next: '^15' } }, null, 2) + '\n';
    const files = toFiles({ 'package.json': pkg });
    const finding = runRules(contextFor(files), { rules: ALL_RULES.filter(r => r.meta.id === 'missing-build-script') }).findings[0];
    expect(finding.patches?.[0].file).toBe('package.json');
    expect(finding.patches?.[0].diff).toContain('+    "build": "next build"');
  });

  it('missing build script: running the build is a check on the patch, not part of the fix', () => {
    const pkg = JSON.stringify({ name: 'x', scripts: { dev: 'next dev' }, dependencies: { next: '^15' } }, null, 2) + '\n';
    const finding = runRules(contextFor(toFiles({ 'package.json': pkg })), { rules: ALL_RULES.filter(r => r.meta.id === 'missing-build-script') }).findings[0];
    expect(finding.checkCommands).toEqual(['npm run build']);
    expect(finding.commands).toBeUndefined();
  });

  it('duplicate dependencies: reinstalling completes the fix, so it stays a fix command', () => {
    const pkg = JSON.stringify({ name: 'x', scripts: { build: 'b' }, dependencies: { react: '^19' }, devDependencies: { react: '^19' } }, null, 2) + '\n';
    const finding = runRules(contextFor(toFiles({ 'package.json': pkg })), { rules: ALL_RULES.filter(r => r.meta.id === 'duplicate-dependencies') }).findings[0];
    expect(finding.commands).toEqual(['npm install']);
    expect(finding.checkCommands).toBeUndefined();
  });

  it('duplicate dependencies are removed from devDependencies only', () => {
    const pkg = JSON.stringify({ name: 'x', scripts: { build: 'b' }, dependencies: { react: '^19' }, devDependencies: { react: '^19', vitest: '^3' } }, null, 2) + '\n';
    const files = toFiles({ 'package.json': pkg });
    const finding = runRules(contextFor(files), { rules: ALL_RULES.filter(r => r.meta.id === 'duplicate-dependencies') }).findings[0];
    const result = JSON.parse(applyPatch(pkg, finding.patches![0])!);
    expect(result.dependencies.react).toBe('^19');
    expect(result.devDependencies).toEqual({ vitest: '^3' });
  });

  it('lockfile conflict deletes stale lockfiles only when the package manager is declared', () => {
    const declared = toFiles({ 'package.json': JSON.stringify({ packageManager: 'pnpm@9.0.0', scripts: { build: 'b' } }), 'package-lock.json': '{}', 'pnpm-lock.yaml': 'lockfileVersion: 9', 'yarn.lock': '' });
    const rule = ALL_RULES.filter(r => r.meta.id === 'lockfile-conflict');
    const f1 = runRules(contextFor(declared), { rules: rule }).findings[0];
    expect(f1.patches?.map(p => p.file).sort()).toEqual(['package-lock.json', 'yarn.lock']);
    expect(f1.commands).toEqual(expect.arrayContaining(['git rm package-lock.json yarn.lock', 'pnpm install']));

    const undeclared = toFiles({ 'package.json': JSON.stringify({ scripts: { build: 'b' } }), 'package-lock.json': '{}', 'yarn.lock': '' });
    const f2 = runRules(contextFor(undeclared), { rules: rule }).findings[0];
    expect(f2.patches ?? []).toHaveLength(0);
  });
});
