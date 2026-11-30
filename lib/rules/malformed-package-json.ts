import { defineRule } from './define';
import { findFile, parseJsonSafe } from './util';

export default defineRule({
  id: 'malformed-package-json',
  category: 'INVALID_PACKAGE_SCRIPT',
  description: 'The root package.json is not valid JSON, which breaks every package manager operation.',
  severity: 'critical',
  inputs: ['repo'],
  fixtures: [
    { name: 'trailing comma', expect: 'finding', files: { 'package.json': '{ "name": "x", }' } },
    { name: 'valid json', expect: 'clean', files: { 'package.json': '{ "name": "x" }' } },
  ],
  check({ files }) {
    const pkgFile = findFile(files, 'package.json');
    if (!pkgFile || parseJsonSafe(pkgFile.content)) return [];
    // parseJsonSafe also rejects arrays and primitives, so confirm it is a syntax error.
    try { JSON.parse(pkgFile.content); return []; } catch { /* syntax error: fall through */ }

    return [{
      severity: 'critical',
      confidence: 'high',
      title: 'package.json contains invalid JSON',
      summary: 'package.json cannot be parsed as valid JSON. This will cause all package manager operations to fail.',
      evidence: [{
        source: 'repository',
        file: pkgFile.path,
        excerpt: pkgFile.content.slice(0, 200),
        explanation: 'JSON.parse failed on package.json content.',
      }],
      recommendedAction: 'Validate package.json with a JSON linter (e.g., jsonlint) and fix syntax errors.',
    }];
  },
});
