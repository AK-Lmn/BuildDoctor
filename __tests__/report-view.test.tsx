import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import ReportView from '@/components/ReportView';
import type { DiagnoseResponse } from '@/lib/types';

const result = {
  report: {
    status: 'insufficient-evidence',
    primaryDiagnosis: { title: 'Unknown', category: 'UNKNOWN', severity: 'low', confidence: 'low', summary: 'None', whyItFails: 'None' },
    evidence: [], contributingFactors: [], repairPlan: [], suggestedPatches: [], verificationCommands: [], unresolvedQuestions: [], limitations: [], usedAI: false,
  },
  deterministicFindings: [],
  filesInspected: Array.from({ length: 12 }, (_, index) => `src/file-${index}.ts`),
  aiUsed: false,
  aiSynthesisState: 'not-configured',
  processingMs: 1,
} as DiagnoseResponse;

describe('ReportView states', () => {
  it('shows a calm "No problems found" state for a clean repository', () => {
    const clean = { ...result, report: { ...result.report, status: 'no-issues', primaryDiagnosis: { ...result.report.primaryDiagnosis, title: 'No problems found', severity: 'low' } } } as DiagnoseResponse;
    render(<ReportView input={{ platform: 'local', repositoryUrl: 'https://github.com/o/r' }} result={clean} onNewDiagnosis={() => {}} onAnalyzeAgain={() => {}} />);
    expect(screen.getAllByText('No problems found').length).toBeGreaterThan(0);
  });

  it('keeps the report and explains a late failure instead of replacing it', () => {
    render(<ReportView input={{ platform: 'local', buildLog: 'x' }} result={result} notice="The connection dropped before AI synthesis finished." onNewDiagnosis={() => {}} onAnalyzeAgain={() => {}} />);
    expect(screen.getByRole('status')).toHaveTextContent('The connection dropped before AI synthesis finished.');
  });
});

describe('ReportView ledger', () => {
  it('summarizes the run in one quiet line of real numbers', () => {
    render(<ReportView input={{ platform: 'local', buildLog: 'x' }} result={{ ...result, rulesRun: 27, processingMs: 412, deterministicFindings: [{ id: 'a' } as never, { id: 'b' } as never] }} onNewDiagnosis={() => {}} onAnalyzeAgain={() => {}} />);
    const ledger = screen.getByLabelText('Run summary');
    expect(ledger).toHaveTextContent('412ms');
    expect(ledger).toHaveTextContent('12 files read');
    expect(ledger).toHaveTextContent('27 rules run');
    expect(ledger).toHaveTextContent('2 issues');
  });

  it('uses singular nouns and leaves out a count that was not measured', () => {
    render(<ReportView input={{ platform: 'local', buildLog: 'x' }} result={{ ...result, filesInspected: ['a.json'], rulesRun: undefined, deterministicFindings: [{ id: 'a' } as never] }} onNewDiagnosis={() => {}} onAnalyzeAgain={() => {}} />);
    const ledger = screen.getByLabelText('Run summary');
    expect(ledger).toHaveTextContent('1 file read');
    expect(ledger).toHaveTextContent('1 issue');
    expect(ledger).not.toHaveTextContent('rules run');
  });
});

describe('ReportView inspected files', () => {
  it('initially displays only the ten most relevant inspected files', () => {
    render(<ReportView input={{ repositoryUrl: 'https://github.com/acme/repo', platform: 'local' }} result={result} onNewDiagnosis={() => {}} onAnalyzeAgain={() => {}} />);
    expect(screen.getByText('src/file-9.ts')).toBeInTheDocument();
    expect(screen.queryByText('src/file-10.ts')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Show all inspected files' })).toHaveAttribute('aria-expanded', 'false');
  });
});
