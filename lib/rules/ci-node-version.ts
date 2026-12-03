import { defineRule } from './define';
import { createFilePatch } from './diff';
import { lowestSupportedMajor, majorSatisfies, parseWorkflowNodeVersions } from './node-range';
import { findFile, parseJsonSafe } from './util';
import type { RulePatch } from '../types';

const WORKFLOW = /^\.github\/workflows\/[^/]+\.ya?ml$/;

const pkg = (engines?: string) => JSON.stringify({ name: 'app', scripts: { build: 'next build' }, ...(engines ? { engines: { node: engines } } : {}) }, null, 2) + '\n';
const workflow = (nodeLine: string) => ['name: CI', 'on: [push]', 'jobs:', '  build:', '    runs-on: ubuntu-latest', '    steps:', '      - uses: actions/setup-node@v4', '        with:', `          ${nodeLine}`, ''].join('\n');

export default defineRule({
  id: 'ci-node-version',
  category: 'NODE_VERSION_MISMATCH',
  description: 'A GitHub Actions workflow runs on a Node.js version outside what package.json engines (or .nvmrc) supports.',
  severity: 'high',
  fixable: true,
  inputs: ['repo'],
  fixtures: [
    { name: 'workflow pins Node 16, project needs >=20', expect: 'finding', fixable: true, files: { 'package.json': pkg('>=20'), '.github/workflows/ci.yml': workflow('node-version: 16') } },
    { name: 'quoted version keeps its quotes in the fix', expect: 'finding', fixable: true, files: { 'package.json': pkg('>=20'), '.github/workflows/ci.yml': workflow("node-version: '18.x'") } },
    { name: 'matrix includes an unsupported version: report only', expect: 'finding', files: { 'package.json': pkg('>=20'), '.github/workflows/ci.yml': workflow('node-version: ${{ matrix.node }}').replace('    steps:', '    strategy:\n      matrix:\n        node: [18, 20, 22]\n    steps:') } },
    { name: 'workflow Node satisfies engines', expect: 'clean', files: { 'package.json': pkg('>=20'), '.github/workflows/ci.yml': workflow('node-version: 22') } },
    { name: 'no engines or version file: nothing to compare', expect: 'clean', files: { 'package.json': pkg(), '.github/workflows/ci.yml': workflow('node-version: 16') } },
    { name: 'alias such as lts/* cannot be judged', expect: 'clean', files: { 'package.json': pkg('>=20'), '.github/workflows/ci.yml': workflow('node-version: lts/*') } },
  ],
  check({ files, snapshot }) {
    const pkgFile = findFile(files, 'package.json');
    const engines = (parseJsonSafe(pkgFile?.content ?? '')?.engines as { node?: unknown } | undefined)?.node;
    const required = typeof engines === 'string' ? engines : snapshot.nodeVersionRequirement;
    if (!required) return [];
    const source = typeof engines === 'string' ? 'package.json engines.node' : '.nvmrc';

    const offenders = files
      .filter(f => WORKFLOW.test(f.path))
      .flatMap(file => parseWorkflowNodeVersions(file.content).filter(v => majorSatisfies(required, v.major) === false).map(version => ({ file, version })));
    if (offenders.length === 0) return [];

    // Only a single, plain `node-version: N` line can be rewritten safely; matrix lists are left to the reader.
    const target = lowestSupportedMajor(required);
    const patches: RulePatch[] = [];
    if (target !== null) {
      for (const file of new Set(offenders.filter(o => o.version.kind === 'scalar').map(o => o.file))) {
        const lines = file.content.split('\n');
        for (const { file: f, version } of offenders) {
          if (f !== file || version.kind !== 'scalar') continue;
          lines[version.line - 1] = lines[version.line - 1].replace(/(node-version:\s*)(['"]?)[^'"\s#]+\2/, `$1$2${target}$2`);
        }
        const after = lines.join('\n');
        if (after !== file.content) {
          patches.push(createFilePatch({
            file: file.path,
            before: file.content,
            after,
            description: `Run CI on Node ${target}, the lowest LTS that satisfies ${source} "${required}".`,
            confidence: 'medium',
          }));
        }
      }
    }

    const versions = [...new Set(offenders.map(o => o.version.raw))];
    return [{
      severity: 'high',
      confidence: 'medium',
      title: `CI runs Node ${versions.join(', ')} but the project requires "${required}"`,
      summary: `${offenders.length === 1 ? 'A workflow runs' : 'Workflows run'} on Node ${versions.join(', ')}, outside ${source} "${required}". Installs and builds on an unsupported Node can fail in ways that do not reproduce locally.`,
      evidence: offenders.slice(0, 3).map(({ file, version }) => ({
        source: 'configuration' as const,
        file: file.path,
        lineStart: version.line,
        lineEnd: version.line,
        excerpt: file.content.split('\n')[version.line - 1].trim(),
        explanation: `Node ${version.raw} does not satisfy "${required}" from ${source}.`,
      })),
      recommendedAction: `Move the workflow to a Node version that satisfies "${required}", or widen ${source} if the older version is intended.`,
      patches: patches.length ? patches : undefined,
    }];
  },
});
