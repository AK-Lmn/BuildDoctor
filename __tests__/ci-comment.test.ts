import { describe, expect, it } from 'vitest';
import { buildComment, commentMarker } from '@/action/src/comment.mjs';
import { buildDeterministicReport } from '@/lib/gemini';
import { runDeterministicDiagnostics } from '@/lib/diagnostics';
import { detectProject } from '@/lib/detect-project';
import { AI_PATCH_LABEL } from '@/lib/types';
import type { DiagnoseResponse } from '@/lib/types';
import type { GitHubFile } from '@/lib/github/client';

const file = (path: string, content: string): GitHubFile => ({ path, content, size: content.length });
const pkg = JSON.stringify({ name: 'app', packageManager: 'pnpm@9.0.0', scripts: { dev: 'next dev' }, dependencies: { next: '^15' } }, null, 2) + '\n';
const repoFiles = [file('package.json', pkg), file('package-lock.json', '{}'), file('pnpm-lock.yaml', 'x'), file('yarn.lock', 'y')];

function responseFor(files: GitHubFile[], extra: Partial<DiagnoseResponse> = {}): DiagnoseResponse {
  const findings = runDeterministicDiagnostics(null, files, files.length ? detectProject(files, 'o/r') : {});
  return {
    deterministicFindings: findings,
    report: buildDeterministicReport(findings),
    filesInspected: files.map(f => f.path),
    aiUsed: false,
    aiSynthesisState: 'not-configured',
    processingMs: 5,
    contextHash: 'abcdef0123456789',
    ...extra,
  };
}

const run = { workflow: 'CI', url: 'https://github.com/o/r/actions/runs/1', sha: '0123456789abcdef', failedJobs: ['build', 'test'] };

describe('PR comment', () => {
  it('starts with a stable marker so later runs can update the same comment', () => {
    const body = buildComment(responseFor(repoFiles), run);
    expect(body.startsWith(commentMarker('CI'))).toBe(true);
    expect(commentMarker('CI')).not.toBe(commentMarker('Deploy'));
  });

  it('puts deterministic, copy-paste fix commands in one bash block, de-duplicated', () => {
    const body = buildComment(responseFor(repoFiles), run);
    const block = /```bash\n([\s\S]*?)\n```/.exec(body)?.[1] ?? '';
    expect(block).toContain('git rm package-lock.json yarn.lock');
    expect(block).toContain('pnpm install');
    expect(block.match(/pnpm install/g)).toHaveLength(1);
    expect(block).not.toMatch(/^\s*[$>]/m); // plain commands, nothing that breaks copy-paste
  });

  it('shows the patch first and open, then the commands that follow it', () => {
    const body = buildComment(responseFor(repoFiles), run);
    const fix = /### Fix it\n[\s\S]*?(?=\n### )/.exec(body)![0];
    expect(fix.indexOf('<details open>')).toBeGreaterThan(-1);
    expect(fix.indexOf('```diff')).toBeLessThan(fix.indexOf('```bash'));
    expect(fix).toMatch(/Apply the patch/i);
    expect(fix).toMatch(/Then run from the repository root/i);
  });

  it('puts a check command after the fix and labels it as a check', () => {
    const pkg = JSON.stringify({ name: 'app', scripts: { dev: 'next dev' }, dependencies: { next: '^15' } }, null, 2) + '\n';
    const body = buildComment(responseFor([file('package.json', pkg)]), run);
    const fix = /### Fix it\n[\s\S]*?(?=\n### )/.exec(body)![0];
    expect(fix).toMatch(/Then check it/i);
    expect(fix.indexOf('```diff')).toBeLessThan(fix.indexOf('npm run build'));
    expect(fix).not.toMatch(/Run from the repository root:\n\n```bash\nnpm run build/);
  });

  it('calls a check-only block "Check it", never "Fix it"', () => {
    const response = responseFor([]);
    const finding = { id: 'f', ruleId: 'log-typescript-error', category: 'TYPESCRIPT_ERROR' as const, severity: 'high' as const, confidence: 'medium' as const, title: 'TypeScript compilation error', summary: 's', evidence: [], recommendedAction: 'Fix the errors.', checkCommands: ['npx tsc --noEmit'] };
    const body = buildComment({ ...response, deterministicFindings: [finding], report: { ...response.report, status: 'partial' } }, run);
    expect(body).toContain('### Check it');
    expect(body).not.toContain('### Fix it');
    expect(body).toContain('npx tsc --noEmit');
  });

  it('leaves out the generic advice paragraph when a verified patch already says exactly what to do', () => {
    const withPatch = buildComment(responseFor(repoFiles), run);
    expect(withPatch).toContain('package.json does not define a "build" script.'); // the summary stays
    expect(withPatch).not.toContain('e.g. "build": "next build"'); // the hedged advice goes: the patch is exact
    const noPatch = responseFor([]);
    noPatch.report = { ...noPatch.report, status: 'partial', primaryDiagnosis: { ...noPatch.report.primaryDiagnosis, summary: 'Short summary.', whyItFails: 'Because of the thing.' } };
    expect(buildComment(noPatch, run)).toContain('Because of the thing.');
  });

  it('shows rule patches as diffs inside an open section', () => {
    const body = buildComment(responseFor(repoFiles), run);
    expect(body).toMatch(/<details open>[\s\S]*Patches[\s\S]*```diff[\s\S]*--- a\/package-lock\.json[\s\S]*<\/details>/);
  });

  it('labels AI output as unverified and keeps AI commands out of the verified block', () => {
    const response = responseFor(repoFiles);
    response.aiUsed = true;
    response.report = {
      ...response.report,
      usedAI: true,
      repairPlan: [{ order: 1, title: 't', description: 'd', risk: 'low', commands: ['rm -rf node_modules'], expectedOutcome: 'ok' }],
      suggestedPatches: [
        ...response.report.suggestedPatches,
        { file: 'src/a.ts', rationale: 'guess', before: 'a', after: 'b', confidence: 'low', source: 'ai', label: AI_PATCH_LABEL },
      ],
    };
    const body = buildComment(response, run);
    const verified = /### Fix it\n[\s\S]*?(?=\n### )/.exec(body)?.[0] ?? '';
    expect(verified).toContain('pnpm install');
    expect(verified).not.toContain('rm -rf node_modules');
    expect(body).toContain(AI_PATCH_LABEL);
    expect(body.indexOf(AI_PATCH_LABEL)).toBeLessThan(body.indexOf('rm -rf node_modules'));
  });

  it('renders an AI before/after pair as diff lines, with no empty removal line when there is no before', () => {
    const response = responseFor([]);
    response.aiUsed = true;
    response.report = {
      ...response.report, status: 'partial', usedAI: true,
      suggestedPatches: [{ file: 'src/a.ts', rationale: 'add guard', after: 'if (x) {\n  y();\n}', confidence: 'low', source: 'ai', label: AI_PATCH_LABEL }],
    };
    const body = buildComment(response, run);
    expect(body).toContain('```diff\n+ if (x) {\n+   y();\n+ }\n```');
    expect(body).not.toMatch(/^- $/m);
    expect(body).not.toContain('Deletions are covered');
  });

  it('omits the verified fix section entirely when no rule produced commands', () => {
    const response = responseFor([]);
    response.aiUsed = true;
    response.report = { ...response.report, status: 'partial', usedAI: true, repairPlan: [{ order: 1, title: 't', description: 'd', risk: 'low', commands: ['npm cache clean --force'], expectedOutcome: 'ok' }] };
    const body = buildComment(response, run);
    expect(body).not.toContain('### Fix it');
    expect(body).toContain(AI_PATCH_LABEL);
    expect(body.indexOf(AI_PATCH_LABEL)).toBeLessThan(body.indexOf('npm cache clean --force'));
  });

  it('defuses @mentions in model-written text so a comment never pings strangers', () => {
    const response = responseFor(repoFiles);
    response.report = { ...response.report, primaryDiagnosis: { ...response.report.primaryDiagnosis, summary: 'Ask @octocat or @org/team about this' } };
    const body = buildComment(response, run);
    expect(body).not.toMatch(/(^|\s)@octocat/);
    expect(body).not.toMatch(/(^|\s)@org\/team/);
    expect(body).toContain('octocat');
  });

  it('summarizes findings and links back to the failed run', () => {
    const body = buildComment(responseFor(repoFiles), run);
    expect(body).toContain('[CI](https://github.com/o/r/actions/runs/1)');
    expect(body).toContain('`0123456`');
    expect(body).toMatch(/\| high \| .*Multiple competing lockfiles/);
    expect(body).toContain('abcdef01');
    expect(body).toMatch(/static analysis/i);
  });

  it('says plainly when nothing could be diagnosed instead of inventing a fix', () => {
    const body = buildComment(responseFor([]), run);
    expect(body).toMatch(/could not identify/i);
    expect(body).not.toContain('### Fix it');
  });

  it('stays under the GitHub comment size limit by truncating patches', () => {
    const huge = 'x'.repeat(100_000);
    const response = responseFor(repoFiles);
    response.report.suggestedPatches = Array.from({ length: 8 }, (_, i) => ({ file: `f${i}.json`, rationale: 'r', after: 'a', confidence: 'high' as const, source: 'rule' as const, diff: huge.slice(0, 20_000) }));
    const body = buildComment(response, run);
    expect(body.length).toBeLessThan(60_000);
    expect(body).toMatch(/truncated/i);
  });
});
