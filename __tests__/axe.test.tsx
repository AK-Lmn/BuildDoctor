import { render } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';
import HomePage from '@/app/page';
import LoadingState from '@/components/LoadingState';
import ReportView from '@/components/ReportView';
import type { DiagnoseResponse } from '@/lib/types';

/**
 * axe-core against the real components in jsdom. jsdom has no layout, so contrast and target size cannot be
 * measured here: those are covered by design-tokens.test.ts (contrast, from the CSS) and by browser checks.
 * Everything structural runs: names, roles, labels, landmarks, headings, ARIA validity, duplicate ids.
 */
const OPTIONS: axe.RunOptions = {
  runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'wcag2aaa', 'best-practice'] },
  rules: {
    'color-contrast': { enabled: false },
    'color-contrast-enhanced': { enabled: false },
    'target-size': { enabled: false },
    // Page-level checks that only make sense for a whole document, not a rendered fragment.
    region: { enabled: false },
  },
};

async function audit(container: HTMLElement) {
  const results = await axe.run(container, OPTIONS);
  const summary = results.violations.map(v => `${v.id} (${v.impact}): ${v.help}\n  ${v.nodes.slice(0, 2).map(n => n.html.slice(0, 140)).join('\n  ')}`);
  return summary;
}

const report: DiagnoseResponse['report'] = {
  status: 'diagnosed',
  primaryDiagnosis: { title: 'No "build" script in package.json', category: 'BUILD_SCRIPT_MISSING', severity: 'critical', confidence: 'high', summary: 'CI cannot build the project.', whyItFails: 'Vercel runs npm run build.' },
  evidence: [{ id: 'e1', source: 'repository', file: 'package.json', excerpt: '{ "dev": "next dev" }', explanation: 'No build script.', lineStart: 1 }],
  contributingFactors: [{ title: 'Two lockfiles', description: 'Both are committed.', severity: 'high' }],
  repairPlan: [{ order: 1, title: 'Add a build script', description: 'Add "build": "next build".', risk: 'low', commands: ['npm run build'], expectedOutcome: 'CI builds.' }],
  suggestedPatches: [
    { file: 'package.json', rationale: 'Add a build script.', after: 'x', confidence: 'medium', source: 'rule', op: 'modify', diff: '--- a/package.json\n+++ b/package.json\n@@ -1,3 +1,4 @@\n {\n-  "a": 1\n+  "a": 1,\n+  "build": "next build"\n }' },
    { file: 'src/x.ts', rationale: 'guess', before: 'a', after: 'b', confidence: 'low', source: 'ai', label: 'AI-suggested, not verified — check before running.' },
  ],
  verificationCommands: [{ command: 'npm run build', description: 'Rebuild', expectedOutcome: 'Succeeds' }],
  unresolvedQuestions: ['Which Node version does CI use?'],
  limitations: ['Static checks only.'],
  usedAI: false,
};
const response = {
  report, filesInspected: ['package.json', 'next.config.ts'], aiUsed: false, aiSynthesisState: 'not-configured', processingMs: 412, rulesRun: 27,
  deterministicFindings: [{ id: 'f1', ruleId: 'missing-build-script', category: 'BUILD_SCRIPT_MISSING', severity: 'critical', confidence: 'high', title: 'No build script', summary: 's', evidence: [], recommendedAction: 'Add one.', commands: ['npm run build'] }],
  projectSnapshot: { repositoryName: 'o/r', framework: 'Next.js', packageManager: 'npm', primaryLanguage: 'TypeScript', typescriptUsage: true, isMonorepo: false, lockfiles: ['package-lock.json'], configFilesFound: [] },
} as unknown as DiagnoseResponse;

describe('axe-core: no structural accessibility violations', () => {
  it('the home page form', async () => {
    const { container } = render(<HomePage />);
    expect(await audit(container)).toEqual([]);
  });

  it('the loading state, with live findings and every step status', async () => {
    const { container } = render(
      <main>
        <LoadingState
          steps={[
            { stage: 'input', status: 'done', durationMs: 0 },
            { stage: 'repository', status: 'done', detail: 'o/r', durationMs: 412 },
            { stage: 'tree', status: 'active' },
            { stage: 'files', status: 'pending' },
          ]}
          liveFindings={response.deterministicFindings}
          repositoryUrl="https://github.com/o/r"
          platform="vercel"
          githubRateLimit={{ remaining: 59, limit: 60, authenticated: false }}
          onCancel={() => {}}
        />
      </main>
    );
    expect(await audit(container)).toEqual([]);
  });

  it('the full report: findings, evidence, plan, rule and AI patches', async () => {
    const { container } = render(
      <main>
        <ReportView input={{ platform: 'vercel', buildLog: 'x' }} result={response} onNewDiagnosis={() => {}} onAnalyzeAgain={() => {}} />
      </main>
    );
    expect(await audit(container)).toEqual([]);
  });

  it('the report while AI is pending and after a late failure', async () => {
    const { container } = render(
      <main>
        <ReportView input={{ platform: 'vercel', buildLog: 'x' }} result={response} aiPending notice="AI synthesis did not finish: timed out." onNewDiagnosis={() => {}} onAnalyzeAgain={() => {}} />
      </main>
    );
    expect(await audit(container)).toEqual([]);
  });

  it('the clean-repository report', async () => {
    const clean = { ...response, deterministicFindings: [], report: { ...report, status: 'no-issues', repairPlan: [], suggestedPatches: [], contributingFactors: [], evidence: [] } } as unknown as DiagnoseResponse;
    const { container } = render(
      <main>
        <ReportView input={{ platform: 'vercel', repositoryUrl: 'https://github.com/o/r' }} result={clean} onNewDiagnosis={() => {}} onAnalyzeAgain={() => {}} />
      </main>
    );
    expect(await audit(container)).toEqual([]);
  });

  it('is actually running: it flags an unlabeled input and an unnamed button', async () => {
    const { container } = render(<main><h1>t</h1><input type="text" /><button type="button" /></main>);
    const found = (await audit(container)).join('\n');
    expect(found).toMatch(/label/);
    expect(found).toMatch(/button-name/);
  });
});
