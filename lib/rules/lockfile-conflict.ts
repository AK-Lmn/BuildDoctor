import { defineRule } from './define';
import { createDeletePatch } from './diff';
import { LOCKFILES_BY_PM, declaredPackageManager, installCommand } from './util';
import type { RulePatch } from '../types';

const LOCKFILE_NAMES = ['package-lock.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lock'];

const pkg = (extra: Record<string, unknown> = {}) => JSON.stringify({ name: 'app', scripts: { build: 'next build' }, ...extra }, null, 2) + '\n';

export default defineRule({
  id: 'lockfile-conflict',
  category: 'LOCKFILE_CONFLICT',
  description: 'More than one package-manager lockfile is committed, which makes installs non-deterministic.',
  severity: 'high',
  fixable: true,
  inputs: ['repo'],
  fixtures: [
    { name: 'npm and yarn lockfiles with a declared package manager', expect: 'finding', fixable: true, files: { 'package.json': pkg({ packageManager: 'pnpm@9.0.0' }), 'package-lock.json': '{}\n', 'pnpm-lock.yaml': 'lockfileVersion: 9\n', 'yarn.lock': '# yarn\n' } },
    { name: 'two lockfiles, no declared manager: report only, no guessing', expect: 'finding', files: { 'package.json': pkg(), 'package-lock.json': '{}\n', 'yarn.lock': '# yarn\n' } },
    { name: 'single lockfile', expect: 'clean', files: { 'package.json': pkg(), 'package-lock.json': '{}\n' } },
  ],
  check({ files }) {
    const found = LOCKFILE_NAMES.filter(name => files.some(f => f.path.endsWith(name)));
    if (found.length < 2) return [];

    const declared = declaredPackageManager(files);
    const patches: RulePatch[] = [];
    const commands: string[] = [];
    if (declared) {
      const keep = new Set(LOCKFILES_BY_PM[declared]);
      const stale = files
        .map(f => f.path)
        .filter(p => LOCKFILE_NAMES.some(name => p.endsWith(name)) && !keep.has(p.split('/').pop()!))
        .sort();
      for (const file of stale) {
        patches.push(createDeletePatch(file, `Remove ${file}; package.json declares ${declared}.`));
      }
      if (stale.length) {
        commands.push(`git rm ${stale.join(' ')}`, installCommand(declared));
      }
    }

    return [{
      severity: 'high',
      confidence: 'high',
      title: 'Multiple competing lockfiles detected',
      summary: `Found ${found.join(', ')} — having multiple lockfiles causes package manager confusion and non-deterministic installs.`,
      evidence: [{
        source: 'repository',
        excerpt: found.join(', '),
        explanation: 'Multiple lockfiles found in the repository root.',
      }],
      recommendedAction: 'Remove all lockfiles except the one matching your chosen package manager, then regenerate it.',
      patches: patches.length ? patches : undefined,
      commands: commands.length ? commands : undefined,
    }];
  },
});
