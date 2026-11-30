import { describe, expect, it } from 'vitest';
import { applyPatch, createDeletePatch, createFilePatch } from '@/lib/rules/diff';

const before = ['{', '  "name": "x",', '  "scripts": {', '    "dev": "next dev"', '  }', '}', ''].join('\n');
const after = ['{', '  "name": "x",', '  "scripts": {', '    "dev": "next dev",', '    "build": "next build"', '  }', '}', ''].join('\n');

describe('structured diff helpers', () => {
  it('produces a unified diff with hunks for a modification', () => {
    const patch = createFilePatch({ file: 'package.json', before, after, description: 'add build', confidence: 'medium' });
    expect(patch.op).toBe('modify');
    expect(patch.hunks).toHaveLength(1);
    expect(patch.diff).toContain('--- a/package.json');
    expect(patch.diff).toContain('+++ b/package.json');
    expect(patch.diff).toContain('+    "build": "next build"');
    expect(patch.diff).toContain('-    "dev": "next dev"');
    expect(patch.diff).toMatch(/@@ -\d+,\d+ \+\d+,\d+ @@/);
  });

  it('round-trips: applying the patch to the original yields the new content', () => {
    const patch = createFilePatch({ file: 'package.json', before, after, description: 'd', confidence: 'high' });
    expect(applyPatch(before, patch)).toBe(after);
  });

  it('round-trips with separated hunks and a missing trailing newline', () => {
    const a = Array.from({ length: 40 }, (_, i) => `line ${i}`).join('\n');
    const b = a.replace('line 2\n', 'line two\n').replace('line 35\n', 'line 35\nextra\n');
    const patch = createFilePatch({ file: 'f.txt', before: a, after: b, description: 'd', confidence: 'high' });
    expect(patch.hunks.length).toBe(2);
    expect(applyPatch(a, patch)).toBe(b);
  });

  it('emits a delete patch without embedding file content', () => {
    const patch = createDeletePatch('yarn.lock', 'remove stale lockfile');
    expect(patch.op).toBe('delete');
    expect(patch.hunks).toEqual([]);
    expect(patch.diff).toContain('+++ /dev/null');
    expect(applyPatch('anything', patch)).toBeNull();
  });

  it('refuses to apply a patch whose context no longer matches', () => {
    const patch = createFilePatch({ file: 'package.json', before, after, description: 'd', confidence: 'high' });
    expect(() => applyPatch('{ "other": true }\n', patch)).toThrow(/does not apply/);
  });
});
