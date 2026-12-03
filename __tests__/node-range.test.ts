import { describe, expect, it } from 'vitest';
import { lowestSupportedMajor, majorSatisfies, parseWorkflowNodeVersions } from '@/lib/rules/node-range';

describe('majorSatisfies', () => {
  it.each([
    ['>=20', 20, true],
    ['>=20', 18, false],
    ['>=18.18.0', 18, true], // 18.18+ exists, so major 18 can satisfy it
    ['>=18.18.0', 16, false],
    ['^18.18.0 || >=20', 19, false],
    ['^18.18.0 || >=20', 22, true],
    ['^18.18.0 || >=20', 18, true],
    ['>=18 <23', 22, true],
    ['>=18 <23', 23, false],
    ['20', 20, true],
    ['20', 22, false],
    ['v20.11.0', 20, true],
    ['20.x', 20, true],
    ['20.x', 18, false],
    ['~18.17', 18, true],
    ['<21', 20, true],
    ['<21', 22, false],
    ['>16', 18, true],
  ] as const)('range %s with major %i is %s', (range, major, expected) => {
    expect(majorSatisfies(range, major)).toBe(expected);
  });

  it('returns null for ranges it cannot judge, so the rule stays silent instead of guessing', () => {
    expect(majorSatisfies('lts/*', 20)).toBeNull();
    expect(majorSatisfies('latest', 20)).toBeNull();
    expect(majorSatisfies('18.0.0 - 20.0.0', 19)).toBeNull();
    expect(majorSatisfies('', 20)).toBeNull();
  });
});

describe('lowestSupportedMajor', () => {
  it('picks the lowest even (LTS) major that satisfies the range', () => {
    expect(lowestSupportedMajor('>=20')).toBe(20);
    expect(lowestSupportedMajor('>=18.18')).toBe(18);
    expect(lowestSupportedMajor('^22')).toBe(22);
    expect(lowestSupportedMajor('lts/*')).toBeNull();
  });
});

describe('parseWorkflowNodeVersions', () => {
  const yaml = [
    'jobs:',
    '  test:',
    '    strategy:',
    '      matrix:',
    '        node: [18, 20]',
    '    steps:',
    '      - uses: actions/setup-node@v4',
    '        with:',
    '          node-version: 16',
    '      - uses: actions/setup-node@v4',
    '        with:',
    "          node-version: '22.x' # latest",
    '      - uses: actions/setup-node@v4',
    '        with:',
    '          node-version: ${{ matrix.node }}',
    '      - uses: actions/setup-node@v4',
    '        with:',
    '          node-version-file: .nvmrc',
    '      - uses: actions/setup-node@v4',
    '        with:',
    '          node-version: lts/*',
  ].join('\n');

  it('reads scalars and inline matrix lists, and skips expressions, files and aliases', () => {
    const found = parseWorkflowNodeVersions(yaml);
    expect(found.map(f => [f.raw, f.major, f.kind])).toEqual([
      ['18', 18, 'matrix'],
      ['20', 20, 'matrix'],
      ['16', 16, 'scalar'],
      ['22.x', 22, 'scalar'],
    ]);
  });

  it('records the line and the exact text of each scalar so a patch can replace it', () => {
    const scalar = parseWorkflowNodeVersions(yaml).find(f => f.raw === '16')!;
    expect(scalar.line).toBe(9);
    expect(yaml.split('\n')[scalar.line - 1]).toContain('node-version: 16');
  });
});
