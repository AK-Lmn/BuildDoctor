import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import ReportView from '@/components/ReportView';
import type { DiagnoseResponse } from '@/lib/types';

const diff = '--- a/package.json\n+++ b/package.json\n@@ -1,3 +1,4 @@\n {\n-  "a": 1\n+  "a": 1,\n+  "build": "next build"\n }';

const finding = {
  id: 'det-missing-build-script', ruleId: 'missing-build-script', category: 'BUILD_SCRIPT_MISSING', severity: 'critical', confidence: 'high',
  title: 'No "build" script in package.json', summary: 'CI cannot build.', evidence: [], recommendedAction: 'Add a "build" script to package.json.', commands: ['npm run build'],
};

function make(over: Partial<DiagnoseResponse['report']> = {}, findings: unknown[] = [finding]): DiagnoseResponse {
  return {
    deterministicFindings: findings,
    report: {
      status: 'diagnosed',
      primaryDiagnosis: { title: 'No "build" script in package.json', category: 'BUILD_SCRIPT_MISSING', severity: 'critical', confidence: 'high', summary: 'CI cannot build.', whyItFails: 'w' },
      evidence: [{ id: 'e1', source: 'repository', file: 'package.json', excerpt: '{}', explanation: 'x' }],
      contributingFactors: [],
      // A deterministic report copies each finding into one plan step: same title, same commands.
      repairPlan: [{ order: 1, title: 'No "build" script in package.json', description: 'Add a "build" script to package.json.', risk: 'low', files: ['package.json'], commands: ['npm run build'], expectedOutcome: 'ok' }],
      suggestedPatches: [{ file: 'package.json', rationale: 'Add the script.', after: 'x', confidence: 'medium', source: 'rule', op: 'modify', diff }],
      verificationCommands: [], unresolvedQuestions: [], limitations: [], usedAI: false, ...over,
    },
    filesInspected: ['package.json'], aiUsed: false, aiSynthesisState: 'not-configured', processingMs: 5,
  } as unknown as DiagnoseResponse;
}

const view = (result: DiagnoseResponse) =>
  render(<ReportView input={{ platform: 'local', buildLog: 'x' }} result={result} onNewDiagnosis={() => {}} onAnalyzeAgain={() => {}} />);

describe('the fix comes first', () => {
  it('puts the verified commands and diff directly under the diagnosis, before evidence and findings', () => {
    view(make());
    const order = ['primary-diagnosis', 'fix-first-title', 'evidence-title', 'findings-title'].map(id => document.getElementById(id));
    order.forEach(el => expect(el, 'section present').not.toBeNull());
    for (let i = 0; i < order.length - 1; i++) {
      expect(order[i]!.compareDocumentPosition(order[i + 1]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
    const fix = screen.getByRole('region', { name: 'Fix first' });
    expect(within(fix).getByLabelText('Fix commands')).toHaveTextContent('npm run build');
    expect(within(fix).getByLabelText('Unified diff for package.json')).toBeInTheDocument();
    expect(within(fix).getByText('Verified by rule')).toBeInTheDocument();
  });

  it('shows each command and each diff once, not once per section', () => {
    view(make());
    expect(screen.getAllByText('npm run build')).toHaveLength(1);
    expect(screen.getAllByLabelText('Unified diff for package.json')).toHaveLength(1);
  });

  it('does not repeat the finding\'s advice as a plan step with the same title', () => {
    view(make());
    expect(screen.getAllByText('Add a "build" script to package.json.').length).toBe(1);
  });

  it('keeps model-written patches in their own labeled section, apart from verified ones', () => {
    view(make({ suggestedPatches: [
      { file: 'package.json', rationale: 'Add the script.', after: 'x', confidence: 'medium', source: 'rule', op: 'modify', diff },
      { file: 'src/x.ts', rationale: 'guess', before: 'a', after: 'b', confidence: 'low', source: 'ai', label: 'AI-suggested, not verified — check before running.' },
    ] }));
    const ai = screen.getByRole('region', { name: 'AI-suggested patches' });
    expect(within(ai).getByText(/AI-suggested, not verified/)).toBeInTheDocument();
    expect(within(ai).queryByLabelText('Unified diff for package.json')).toBeNull();
    expect(within(screen.getByRole('region', { name: 'Fix first' })).queryByText('guess')).toBeNull();
  });

  it('leaves out the Fix first section when no rule produced a command or a diff', () => {
    view(make({ suggestedPatches: [] }, [{ ...finding, commands: undefined }]));
    expect(screen.queryByRole('region', { name: 'Fix first' })).toBeNull();
  });

  it('still lists plan commands that no rule verified, such as ones a model wrote', () => {
    view(make({ usedAI: true, repairPlan: [{ order: 1, title: 'Clear the cache', description: 'd', risk: 'low', commands: ['npm cache clean --force'], expectedOutcome: 'ok' }] }));
    expect(screen.getByLabelText('Commands for step 1')).toHaveTextContent('npm cache clean --force');
  });

  it('shows the diff before the commands that follow it', () => {
    view(make());
    const fix = screen.getByRole('region', { name: 'Fix first' });
    const diffEl = within(fix).getByLabelText('Unified diff for package.json');
    const commandsEl = within(fix).getByLabelText('Fix commands');
    expect(diffEl.compareDocumentPosition(commandsEl) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(fix).getByText(/then run from the repository root/i)).toBeInTheDocument();
  });

  it('keeps a check command apart from fix commands and puts it last', () => {
    const checkFinding = { ...finding, commands: undefined, checkCommands: ['npm run build'] };
    view(make({}, [checkFinding]));
    const fix = screen.getByRole('region', { name: 'Fix first' });
    expect(within(fix).queryByLabelText('Fix commands')).toBeNull();
    const check = within(fix).getByLabelText('Check commands');
    expect(check).toHaveTextContent('npm run build');
    expect(within(fix).getByLabelText('Unified diff for package.json').compareDocumentPosition(check) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(fix).getByText(/then check it/i)).toBeInTheDocument();
    expect(screen.getAllByText('npm run build')).toHaveLength(1); // not repeated in the plan
  });

  it('titles a block with only check commands "Check first", never "Fix first"', () => {
    view(make({ suggestedPatches: [] }, [{ ...finding, commands: undefined, checkCommands: ['npx tsc --noEmit'] }]));
    expect(screen.queryByRole('region', { name: 'Fix first' })).toBeNull();
    const check = screen.getByRole('region', { name: 'Check first' });
    expect(within(check).getByLabelText('Check commands')).toHaveTextContent('npx tsc --noEmit');
  });
});
