import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import HomePage from '@/app/page';
import ReportView from '@/components/ReportView';
import { FilterGroup } from '@/components/ui/filter-group';
import { Button } from '@/components/ui/button';
import { useState } from 'react';
import type { DiagnoseResponse } from '@/lib/types';

const report: DiagnoseResponse['report'] = {
  status: 'partial',
  primaryDiagnosis: { title: 'Peer dependency conflict', category: 'PEER_DEPENDENCY_CONFLICT', severity: 'high', confidence: 'high', summary: 'summary', whyItFails: 'why' },
  evidence: [{ id: 'e1', source: 'build-log', excerpt: 'npm ERR! code ERESOLVE', explanation: 'matched', lineStart: 1 }],
  contributingFactors: [], repairPlan: [{ order: 1, title: 'Fix', description: 'd', risk: 'low', commands: ['npm install'], expectedOutcome: 'ok' }],
  suggestedPatches: [{ file: 'package.json', rationale: 'r', after: 'x', confidence: 'high', source: 'rule', diff: '--- a/package.json\n+++ b/package.json\n@@ -1,1 +1,1 @@\n-a\n+b' }],
  verificationCommands: [], unresolvedQuestions: [], limitations: [], usedAI: false,
};
const result = {
  report, deterministicFindings: [], filesInspected: [], aiUsed: false, aiSynthesisState: 'not-configured', processingMs: 3,
} as DiagnoseResponse;

describe('keyboard and screen reader support', () => {
  it('gives the page a skip link that targets the main landmark', () => {
    render(<HomePage />);
    const skip = screen.getByRole('link', { name: /skip to main content/i });
    expect(skip).toHaveAttribute('href', '#main-content');
    expect(document.getElementById('main-content')).toBeInTheDocument();
    expect(screen.getByRole('banner')).toBeInTheDocument();
    expect(screen.getByRole('contentinfo')).toBeInTheDocument();
  });

  it('labels every form control, and the platform picker is a listbox trigger rather than a native select', () => {
    const { container } = render(<HomePage />);
    expect(container.querySelector('select:not([aria-hidden="true"])')).toBeNull(); // Radix keeps a hidden, inert select only for native form submission
    for (const name of [/repository url/i, /^build log/i]) {
      expect(screen.getByLabelText(name, { selector: 'input, textarea' })).toBeInTheDocument();
    }
    // Branch and project context live under the Advanced disclosure, closed until asked for (see landing.test.tsx).
    expect(screen.queryByLabelText(/branch, tag, or commit/i)).toBeNull();
    expect(screen.getByRole('combobox', { name: /deployment platform/i })).toBeInTheDocument();
  });

  it('every button on the form has an accessible name', () => {
    render(<HomePage />);
    for (const button of screen.getAllByRole('button')) {
      expect(button, button.outerHTML).toHaveAccessibleName();
    }
  });

  it('reports field errors through role=alert and aria-invalid', async () => {
    const user = userEvent.setup();
    render(<HomePage />);
    await user.click(screen.getByRole('button', { name: /^diagnose$/i }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/provide a repository url/i);
    expect(screen.getByLabelText(/repository url/i, { selector: 'input' })).toHaveAttribute('aria-invalid', 'true');
  });

  it('filter group: one tab stop, arrow keys move the selection, the selection can never be cleared', async () => {
    function Harness() {
      const [value, setValue] = useState('all');
      return <FilterGroup label="Filter" value={value} onValueChange={setValue} options={[{ value: 'all', label: 'All' }, { value: 'high', label: 'High' }, { value: 'low', label: 'Low' }]} />;
    }
    const user = userEvent.setup();
    render(<Harness />);
    const group = screen.getByRole('radiogroup', { name: 'Filter' });
    const all = within(group).getByRole('radio', { name: 'All' });
    expect(all).toBeChecked();

    await user.tab();
    expect(all).toHaveFocus();
    await user.keyboard('{ArrowRight}');
    expect(within(group).getByRole('radio', { name: 'High' })).toHaveFocus();
    await user.keyboard(' ');
    expect(within(group).getByRole('radio', { name: 'High' })).toBeChecked();

    await user.click(within(group).getByRole('radio', { name: 'High' }));
    expect(within(group).getByRole('radio', { name: 'High' })).toBeChecked(); // pressing again does not deselect
    expect(within(group).getAllByRole('radio').filter(r => (r as HTMLInputElement).getAttribute('aria-checked') === 'true')).toHaveLength(1);
  });

  it('report: evidence expands from the keyboard, code regions are focusable, sections are named', async () => {
    const user = userEvent.setup();
    render(<ReportView input={{ platform: 'local', buildLog: 'x' }} result={result} onNewDiagnosis={() => {}} onAnalyzeAgain={() => {}} />);

    expect(screen.getByRole('region', { name: 'Evidence (1)' })).toBeInTheDocument();
    const trigger = screen.getByRole('button', { name: /expand evidence/i });
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    trigger.focus();
    await user.keyboard('{Enter}');
    expect(screen.getByRole('button', { name: /collapse evidence/i })).toHaveAttribute('aria-expanded', 'true');

    for (const code of [screen.getByLabelText('Commands for step 1'), screen.getByLabelText('Unified diff for package.json')]) {
      expect(code).toHaveAttribute('tabindex', '0'); // scrollable code must be reachable without a mouse
    }
    expect(screen.getByText('Verified by rule')).toBeInTheDocument();
  });

  it('buttons reserve a 44px target and expose busy/disabled state', () => {
    render(
      <>
        <Button>Plain</Button>
        <Button loading>Working</Button>
      </>
    );
    expect(screen.getByRole('button', { name: 'Plain' }).className).toContain('min-h-11');
    const busy = screen.getByRole('button', { name: 'Working' });
    expect(busy).toHaveAttribute('aria-busy', 'true');
    expect(busy).toBeDisabled();
  });
});
