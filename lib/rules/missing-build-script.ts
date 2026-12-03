import { defineRule } from './define';
import { findFile, jsonEditPatch, parseJsonSafe, runCommand } from './util';

/** Build commands we are confident about, keyed by the framework detectProject() reports. */
const BUILD_BY_FRAMEWORK: Record<string, string> = {
  'Next.js': 'next build',
  'React (Vite)': 'vite build',
  'Vue (Vite)': 'vite build',
  SvelteKit: 'vite build',
  Astro: 'astro build',
  Nuxt: 'nuxt build',
};

export default defineRule({
  id: 'missing-build-script',
  category: 'BUILD_SCRIPT_MISSING',
  description: 'The root package.json has no "build" script, so CI/CD platforms cannot build the project.',
  severity: 'critical',
  fixable: true,
  inputs: ['repo'],
  fixtures: [
    { name: 'Next.js app without a build script', expect: 'finding', fixable: true, files: { 'package.json': JSON.stringify({ name: 'app', scripts: { dev: 'next dev' }, dependencies: { next: '^15.0.0' } }, null, 2) + '\n' } },
    { name: 'unknown framework: report only, no guessed command', expect: 'finding', files: { 'package.json': JSON.stringify({ name: 'lib', scripts: {} }, null, 2) + '\n' } },
    { name: 'build script present', expect: 'clean', files: { 'package.json': JSON.stringify({ name: 'app', scripts: { build: 'next build' } }, null, 2) + '\n' } },
    { name: 'nested fixture package is ignored', expect: 'clean', files: { 'package.json': JSON.stringify({ scripts: { build: 'x' } }), 'test/fixtures/empty/package.json': JSON.stringify({ scripts: {} }) } },
  ],
  check({ files, snapshot }) {
    const pkgFile = findFile(files, 'package.json');
    if (!pkgFile) return [];
    const pkg = parseJsonSafe(pkgFile.content) as { scripts?: Record<string, string> } | null;
    if (!pkg) return [];
    if (pkg.scripts?.build) return [];

    const buildCommand = snapshot.framework ? BUILD_BY_FRAMEWORK[snapshot.framework] : undefined;
    const patch = buildCommand
      ? jsonEditPatch(
          pkgFile,
          value => {
            const scripts = (value.scripts && typeof value.scripts === 'object' ? value.scripts : {}) as Record<string, string>;
            scripts.build = buildCommand;
            value.scripts = scripts;
          },
          `Add "build": "${buildCommand}" to package.json scripts (inferred from ${snapshot.framework}).`,
          'medium'
        )
      : null;

    return [{
      severity: 'critical',
      confidence: 'high',
      title: 'No "build" script in package.json',
      summary: 'package.json does not define a "build" script. CI/CD platforms require this to build the project.',
      evidence: [{
        source: 'repository',
        file: pkgFile.path,
        excerpt: JSON.stringify(pkg.scripts ?? {}, null, 2).slice(0, 300),
        explanation: 'No build script found in scripts field.',
      }],
      recommendedAction: 'Add a "build" script to package.json, e.g. "build": "next build" or "build": "vite build".',
      patches: patch ? [patch] : undefined,
      // Rebuilding confirms the patch worked. It is not the fix itself.
      checkCommands: patch ? [runCommand(snapshot.packageManager, 'build')] : undefined,
    }];
  },
});
