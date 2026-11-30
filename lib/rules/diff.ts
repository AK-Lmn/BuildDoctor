/**
 * Minimal structured unified-diff generator and applier.
 * Rules use this to emit patches; tests use applyPatch() to prove a patch really fixes the finding.
 */

import type { Confidence, PatchHunk, RulePatch } from '../types';

const CONTEXT = 3;
/** Above this many line comparisons, fall back to a whole-file replacement hunk. */
const MAX_LCS_CELLS = 4_000_000;

interface Op { t: ' ' | '-' | '+'; text: string }

function splitLines(content: string): { lines: string[]; eol: boolean } {
  if (content === '') return { lines: [], eol: false };
  const eol = content.endsWith('\n');
  const lines = (eol ? content.slice(0, -1) : content).split('\n');
  return { lines, eol };
}

function diffOps(a: string[], b: string[]): Op[] {
  const n = a.length;
  const m = b.length;
  if (n * m > MAX_LCS_CELLS) {
    return [...a.map<Op>(text => ({ t: '-', text })), ...b.map<Op>(text => ({ t: '+', text }))];
  }
  // LCS table (suffix form so the walk below is forward).
  const lcs: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }
  const ops: Op[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) { ops.push({ t: ' ', text: a[i] }); i++; j++; }
    else if (lcs[i + 1][j] >= lcs[i][j + 1]) { ops.push({ t: '-', text: a[i] }); i++; }
    else { ops.push({ t: '+', text: b[j] }); j++; }
  }
  while (i < n) ops.push({ t: '-', text: a[i++] });
  while (j < m) ops.push({ t: '+', text: b[j++] });
  return ops;
}

function buildHunks(ops: Op[]): PatchHunk[] {
  const changeIdx: number[] = [];
  ops.forEach((op, idx) => { if (op.t !== ' ') changeIdx.push(idx); });
  if (changeIdx.length === 0) return [];

  // Group changes whose context windows overlap.
  const groups: Array<[number, number]> = [];
  let [start, end] = [changeIdx[0], changeIdx[0]];
  for (const idx of changeIdx.slice(1)) {
    if (idx - end <= CONTEXT * 2) end = idx;
    else { groups.push([start, end]); [start, end] = [idx, idx]; }
  }
  groups.push([start, end]);

  return groups.map(([first, last]) => {
    const from = Math.max(0, first - CONTEXT);
    const to = Math.min(ops.length - 1, last + CONTEXT);
    const before = ops.slice(0, from);
    const slice = ops.slice(from, to + 1);
    const oldBefore = before.filter(o => o.t !== '+').length;
    const newBefore = before.filter(o => o.t !== '-').length;
    const oldLines = slice.filter(o => o.t !== '+').length;
    const newLines = slice.filter(o => o.t !== '-').length;
    return {
      oldStart: oldLines === 0 ? oldBefore : oldBefore + 1,
      oldLines,
      newStart: newLines === 0 ? newBefore : newBefore + 1,
      newLines,
      lines: slice.map(o => o.t + o.text),
    };
  });
}

function renderDiff(file: string, hunks: PatchHunk[], deleted: boolean): string {
  const out = [`--- a/${file}`, deleted ? '+++ /dev/null' : `+++ b/${file}`];
  for (const h of hunks) {
    out.push(`@@ -${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@`, ...h.lines);
  }
  return out.join('\n');
}

export function createFilePatch(input: {
  file: string;
  before: string;
  after: string;
  description: string;
  confidence: Confidence;
}): RulePatch {
  const a = splitLines(input.before);
  const b = splitLines(input.after);
  const hunks = buildHunks(diffOps(a.lines, b.lines));
  return {
    file: input.file,
    op: 'modify',
    description: input.description,
    confidence: input.confidence,
    hunks,
    diff: renderDiff(input.file, hunks, false),
  };
}

/** Delete patches deliberately carry no hunks: lockfiles can be megabytes and the content adds nothing. */
export function createDeletePatch(file: string, description: string, confidence: Confidence = 'high'): RulePatch {
  return { file, op: 'delete', description, confidence, hunks: [], diff: renderDiff(file, [], true) };
}

/** Applies a modify patch. Returns null for a delete patch. Throws if the context does not match. */
export function applyPatch(content: string, patch: RulePatch): string | null {
  if (patch.op === 'delete') return null;
  const { lines, eol } = splitLines(content);
  const out: string[] = [];
  let cursor = 0;
  for (const hunk of patch.hunks) {
    const startIdx = hunk.oldLines === 0 ? hunk.oldStart : hunk.oldStart - 1;
    if (startIdx < cursor) throw new Error(`Patch for ${patch.file} does not apply: overlapping hunks`);
    out.push(...lines.slice(cursor, startIdx));
    let idx = startIdx;
    for (const line of hunk.lines) {
      const op = line[0];
      const text = line.slice(1);
      if (op === '+') { out.push(text); continue; }
      if (lines[idx] !== text) throw new Error(`Patch for ${patch.file} does not apply at line ${idx + 1}`);
      if (op === ' ') out.push(text);
      idx++;
    }
    cursor = idx;
  }
  out.push(...lines.slice(cursor));
  return out.join('\n') + (eol && out.length ? '\n' : '');
}
