import { defineRule } from './define';
import { findFile, installCommand, jsonEditPatch, parseJsonSafe } from './util';

const withDupes = JSON.stringify({ name: 'app', scripts: { build: 'next build' }, dependencies: { react: '^19.0.0' }, devDependencies: { react: '^19.0.0', vitest: '^3.0.0' } }, null, 2) + '\n';

export default defineRule({
  id: 'duplicate-dependencies',
  category: 'PEER_DEPENDENCY_CONFLICT',
  description: 'A package is declared in both dependencies and devDependencies, which can cause version conflicts.',
  severity: 'medium',
  fixable: true,
  inputs: ['repo'],
  fixtures: [
    { name: 'react in both sections', expect: 'finding', fixable: true, files: { 'package.json': withDupes } },
    { name: 'disjoint sections', expect: 'clean', files: { 'package.json': JSON.stringify({ dependencies: { react: '1' }, devDependencies: { vitest: '1' } }) } },
  ],
  check({ files, snapshot }) {
    const pkgFile = findFile(files, 'package.json');
    if (!pkgFile) return [];
    const pkg = parseJsonSafe(pkgFile.content) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    } | null;
    if (!pkg) return [];

    const devDeps = Object.keys(pkg.devDependencies ?? {});
    const duplicates = Object.keys(pkg.dependencies ?? {}).filter(d => devDeps.includes(d));
    if (duplicates.length === 0) return [];

    // Runtime wins: a package that is needed at runtime must stay in dependencies.
    const patch = jsonEditPatch(
      pkgFile,
      value => {
        const dev = { ...((value.devDependencies as Record<string, string>) ?? {}) };
        for (const name of duplicates) delete dev[name];
        if (Object.keys(dev).length) value.devDependencies = dev;
        else delete value.devDependencies;
      },
      `Remove ${duplicates.join(', ')} from devDependencies (kept in dependencies).`,
      'high'
    );

    return [{
      severity: 'medium',
      confidence: 'high',
      title: `Packages in both dependencies and devDependencies: ${duplicates.slice(0, 5).join(', ')}`,
      summary: `These packages are declared in both dependencies and devDependencies (${duplicates.join(', ')}), which can cause version conflicts.`,
      evidence: [{
        source: 'repository',
        file: pkgFile.path,
        excerpt: `Duplicates: ${duplicates.join(', ')}`,
        explanation: 'Package appears in both dependencies and devDependencies.',
      }],
      recommendedAction: 'Move these packages to only one section. Runtime packages belong in dependencies; build-time-only in devDependencies.',
      patches: patch ? [patch] : undefined,
      commands: patch ? [installCommand(snapshot.packageManager)] : undefined,
    }];
  },
});
