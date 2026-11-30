import { defineRule } from './define';
import { createDeletePatch } from './diff';
import { LOCKFILES_BY_PM, declaredPackageManager, installCommand } from './util';
import type { PackageManager } from './util';
import type { RulePatch } from '../types';

const pkg = (extra: Record<string, unknown> = {}) => JSON.stringify({ name: 'app', scripts: { build: 'next build' }, ...extra }, null, 2) + '\n';

export default defineRule({
  id: 'package-manager-mismatch',
  category: 'PACKAGE_MANAGER_MISMATCH',
  description: 'The package manager declared in package.json does not match the lockfile that is committed.',
  severity: 'high',
  fixable: true,
  inputs: ['repo'],
  fixtures: [
    { name: 'pnpm declared, npm lockfile present', expect: 'finding', fixable: true, files: { 'package.json': pkg({ packageManager: 'pnpm@8.15.0' }), 'package-lock.json': '{}\n' } },
    { name: 'pnpm declared with pnpm lockfile', expect: 'clean', files: { 'package.json': pkg({ packageManager: 'pnpm@8.15.0' }), 'pnpm-lock.yaml': 'lockfileVersion: 9\n' } },
    { name: 'no declared manager, lockfile inferred: report only', expect: 'finding', files: { 'package.json': pkg(), 'yarn.lock': '# yarn\n', 'package-lock.json': '{}\n' } },
  ],
  check({ files, snapshot }) {
    const declared = declaredPackageManager(files);
    const pmName = (declared ?? snapshot.packageManager) as PackageManager | undefined;
    if (!pmName) return [];

    const has = (...names: string[]) => files.some(f => names.some(n => f.path.endsWith(n)));
    const hasPackageLock = has('package-lock.json');
    const hasYarnLock = has('yarn.lock');
    const hasPnpmLock = has('pnpm-lock.yaml');
    const hasBunLock = has('bun.lock', 'bun.lockb');

    const mismatch =
      (pmName === 'pnpm' && (hasPackageLock || hasYarnLock || hasBunLock)) ||
      (pmName === 'yarn' && (hasPackageLock || hasPnpmLock || hasBunLock)) ||
      (pmName === 'npm' && (hasYarnLock || hasPnpmLock || hasBunLock)) ||
      (pmName === 'bun' && (hasPackageLock || hasYarnLock || hasPnpmLock));
    if (!mismatch) return [];

    const patches: RulePatch[] = [];
    const commands: string[] = [];
    if (declared) {
      const keep = new Set(LOCKFILES_BY_PM[declared]);
      const all = Object.values(LOCKFILES_BY_PM).flat();
      const stale = files.map(f => f.path).filter(p => all.includes(p.split('/').pop()!) && !keep.has(p.split('/').pop()!)).sort();
      for (const file of stale) patches.push(createDeletePatch(file, `Remove ${file}; package.json declares ${declared}.`));
      if (stale.length) commands.push(`git rm ${stale.join(' ')}`, installCommand(declared));
    }

    return [{
      severity: 'high',
      confidence: 'high',
      title: `Package manager mismatch: ${pmName} declared but different lockfile present`,
      summary: `package.json declares ${pmName} but a conflicting lockfile is present. CI may use a different package manager than development.`,
      evidence: [{
        source: 'repository',
        excerpt: `packageManager: ${pmName}, lockfiles: ${snapshot.lockfiles?.join(', ')}`,
        explanation: 'The declared package manager and lockfile do not match.',
      }],
      recommendedAction: `Delete the conflicting lockfiles and run \`${pmName} install\` to generate the correct lockfile.`,
      patches: patches.length ? patches : undefined,
      commands: commands.length ? commands : undefined,
    }];
  },
});
