import { defineRule } from './define';
import { findFile, parseJsonSafe } from './util';

export default defineRule({
  id: 'node-version-mismatch',
  category: 'NODE_VERSION_MISMATCH',
  description: 'The Node version in vercel.json differs from the version required by package.json engines or .nvmrc.',
  severity: 'high',
  inputs: ['repo'],
  fixtures: [
    {
      name: 'engines >=20 but vercel pins 18',
      expect: 'finding',
      files: {
        'package.json': JSON.stringify({ name: 'app', engines: { node: '>=20' }, scripts: { build: 'x' } }),
        'vercel.json': JSON.stringify({ build: { env: { NODE_VERSION: '18' } } }),
      },
    },
    {
      name: 'versions agree',
      expect: 'clean',
      files: {
        'package.json': JSON.stringify({ name: 'app', engines: { node: '>=20' }, scripts: { build: 'x' } }),
        'vercel.json': JSON.stringify({ build: { env: { NODE_VERSION: '20' } } }),
      },
    },
  ],
  check({ files, snapshot }) {
    const required = snapshot.nodeVersionRequirement;
    if (!required) return [];
    const vercelFile = findFile(files, 'vercel.json');
    if (!vercelFile) return [];

    const vercel = parseJsonSafe(vercelFile.content) as { build?: { env?: { NODE_VERSION?: string } } } | null;
    const vercelNode = vercel?.build?.env?.NODE_VERSION;
    if (!vercelNode || required.includes(vercelNode)) return [];

    return [{
      severity: 'high',
      confidence: 'medium',
      title: `Node version mismatch: package.json requires "${required}", Vercel config specifies "${vercelNode}"`,
      summary: 'The Node version required by package.json engines field differs from the Vercel deployment configuration.',
      evidence: [{
        source: 'configuration',
        file: 'vercel.json',
        excerpt: `NODE_VERSION: ${vercelNode}`,
        explanation: 'Vercel build environment NODE_VERSION differs from package.json engines.node.',
      }],
      recommendedAction: 'Align the Node version in vercel.json with package.json engines.node.',
    }];
  },
});
