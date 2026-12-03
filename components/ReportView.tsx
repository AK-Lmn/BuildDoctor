'use client';

import { useCallback, useState } from 'react';
import { AlertCircle, Check, CheckCircle2, ChevronDown, Copy, Download, HelpCircle, Loader2, RotateCcw } from 'lucide-react';
import { Collapsible } from 'radix-ui';
import type { DiagnoseInput, DiagnoseResponse, ReportFilter } from '@/lib/types';
import { generateMarkdownReport } from '@/lib/export';
import { cn } from '@/lib/cn';
import { Badge, Tag, toneFor } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, Section, SectionTitle } from '@/components/ui/card';
import { CodeBlock, DiffBlock } from '@/components/ui/code-block';
import { FilterGroup } from '@/components/ui/filter-group';

interface Props {
  input: DiagnoseInput;
  result: DiagnoseResponse;
  onNewDiagnosis: () => void;
  onAnalyzeAgain: () => void;
  /** True while AI synthesis is still running and `result` is the deterministic report. */
  aiPending?: boolean;
  /** A late failure explained in place: the report stays, this says what did not finish. */
  notice?: string;
}

const FILTERS: ReadonlyArray<{ value: ReportFilter; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'critical', label: 'Critical' },
  { value: 'high', label: 'High' },
  { value: 'medium', label: 'Medium' },
  { value: 'low', label: 'Low' },
  { value: 'log-evidence', label: 'Log evidence' },
  { value: 'repository-evidence', label: 'Repo evidence' },
  { value: 'patches', label: 'Patches' },
];

const SEVERITY_FILTERS = new Set<ReportFilter>(['critical', 'high', 'medium', 'low']);
const INSPECTED_FILES_PREVIEW = 10;

const plural = (count: number, noun: string) => `${count.toLocaleString('en-US')} ${noun}${count === 1 ? '' : 's'}`;

const STATUS_LABEL = {
  diagnosed: 'Diagnosis complete',
  partial: 'Partial diagnosis',
  'insufficient-evidence': 'Insufficient evidence',
  'no-issues': 'No problems found',
} as const;

/** Evidence rows expand in place. A real button, so keyboard and screen reader users can open them. */
function EvidenceRow({ evidence }: { evidence: DiagnoseResponse['report']['evidence'][number] }) {
  const [open, setOpen] = useState(false);
  return (
    <Collapsible.Root open={open} onOpenChange={setOpen} className="py-3">
      <Collapsible.Trigger className="group flex min-h-11 w-full items-center gap-3 rounded-control text-left">
        <Badge tone={evidence.source === 'build-log' ? 'info' : 'medium'}>{evidence.source}</Badge>
        {evidence.file && (
          <Tag className="min-w-0 flex-1 truncate">
            {evidence.file}
            {evidence.lineStart ? `:${evidence.lineStart}` : ''}
          </Tag>
        )}
        <ChevronDown aria-hidden className="ml-auto size-4 shrink-0 text-fg-muted transition-transform duration-150 group-data-[state=open]:rotate-180" />
        <span className="sr-only">{open ? 'Collapse evidence' : 'Expand evidence'}</span>
      </Collapsible.Trigger>
      <pre
        tabIndex={0}
        aria-label="Evidence excerpt"
        className={cn(
          'my-2 overflow-auto rounded-control bg-sunken p-4 font-mono text-xs break-words whitespace-pre-wrap text-fg',
          open ? 'max-h-none' : 'max-h-20'
        )}
      >
        {evidence.excerpt.slice(0, 500)}
      </pre>
      <p className="m-0 text-sm text-fg-muted">{evidence.explanation}</p>
    </Collapsible.Root>
  );
}

type Patch = DiagnoseResponse['report']['suggestedPatches'][number];

function PatchItem({ patch }: { patch: Patch }) {
  return (
    <li>
      <div className="mb-2 flex flex-wrap items-center gap-x-4 gap-y-1">
        <Badge tone={patch.source === 'rule' ? 'low' : 'medium'}>{patch.source === 'rule' ? 'Verified by rule' : 'AI-suggested'}</Badge>
        <span className="text-sm text-fg-muted">{patch.confidence} confidence</span>
      </div>
      <p className="mb-3 text-sm text-fg-muted">{patch.rationale}</p>
      {patch.label && (
        <p role="note" className="mb-3 text-sm font-medium text-medium">
          {patch.label}
        </p>
      )}
      {patch.diff ? (
        <DiffBlock label={`Unified diff for ${patch.file}`} file={patch.file} diff={patch.diff} />
      ) : (
        <div className="flex flex-col gap-3">
          <code className="text-sm break-all text-fg">{patch.file}</code>
          {patch.before && (
            <div>
              <p className="mb-1 text-xs font-medium text-critical">Before</p>
              <CodeBlock label={`Before, ${patch.file}`}>{patch.before}</CodeBlock>
            </div>
          )}
          <div>
            <p className="mb-1 text-xs font-medium text-low">After</p>
            <CodeBlock label={`After, ${patch.file}`}>{patch.after}</CodeBlock>
          </div>
        </div>
      )}
    </li>
  );
}

export default function ReportView({ input, result, onNewDiagnosis, onAnalyzeAgain, aiPending = false, notice }: Props) {
  const [filter, setFilter] = useState<ReportFilter>('all');
  const [copied, setCopied] = useState(false);
  const [showAllInspectedFiles, setShowAllInspectedFiles] = useState(false);

  const { report, projectSnapshot, deterministicFindings, filesInspected, githubRateLimit, aiUsed, processingMs, aiMeta } = result;
  const pd = report.primaryDiagnosis;

  const markCopied = useCallback(() => {
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }, []);

  const handleCopyMarkdown = useCallback(() => {
    const md = generateMarkdownReport(input, result);
    navigator.clipboard.writeText(md).then(markCopied).catch(() => {
      // Fallback for environments without the async clipboard API
      const ta = document.createElement('textarea');
      ta.value = md;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
      markCopied();
    });
  }, [input, result, markCopied]);

  const handleDownloadJSON = useCallback(() => {
    // A safe export: no raw secrets, no full logs.
    const safeExport = {
      report: result.report,
      projectSnapshot: result.projectSnapshot,
      deterministicFindings: result.deterministicFindings,
      filesInspected: result.filesInspected,
      githubRateLimit: result.githubRateLimit,
      aiUsed: result.aiUsed,
      processingMs: result.processingMs,
      exportedAt: new Date().toISOString(),
    };
    const blob = new Blob([JSON.stringify(safeExport, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'builddoctor-report.json';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }, [result]);

  // Rules own the verified fix: its diff, then the commands that finish it, then the commands that only check it.
  // Each is shown once, right under the diagnosis.
  const fixCommands = [...new Set(deterministicFindings.flatMap(f => f.commands ?? []))];
  const checkCommands = [...new Set(deterministicFindings.flatMap(f => f.checkCommands ?? []))].filter(c => !fixCommands.includes(c));
  const verifiedCommands = [...fixCommands, ...checkCommands];
  const rulePatches = report.suggestedPatches.filter(p => p.source === 'rule');
  const modelPatches = report.suggestedPatches.filter(p => p.source !== 'rule');
  const hasFix = fixCommands.length > 0 || rulePatches.length > 0;
  const hasFixBlock = hasFix || checkCommands.length > 0;
  const planTitles = new Set(report.repairPlan.map(step => step.title));

  const filteredFindings = deterministicFindings.filter(f => !SEVERITY_FILTERS.has(filter) || f.severity === filter);
  const filteredEvidence = report.evidence.filter(ev => {
    if (filter === 'log-evidence') return ev.source === 'build-log';
    if (filter === 'repository-evidence') return ev.source === 'repository' || ev.source === 'configuration';
    return true;
  });

  const showFindings = filter !== 'patches' && (filter === 'all' || SEVERITY_FILTERS.has(filter)) && filteredFindings.length > 0;
  const snapshotItems = projectSnapshot
    ? [
        { label: 'Framework', value: projectSnapshot.framework },
        { label: 'Package manager', value: projectSnapshot.packageManager && projectSnapshot.packageManager + (projectSnapshot.packageManagerVersion ? ' ' + projectSnapshot.packageManagerVersion : '') },
        { label: 'Language', value: projectSnapshot.primaryLanguage },
        { label: 'Node required', value: projectSnapshot.nodeVersionRequirement },
        { label: 'TypeScript', value: projectSnapshot.typescriptUsage ? 'Yes' : 'No' },
        { label: 'Monorepo', value: projectSnapshot.isMonorepo ? 'Yes' : 'No' },
        { label: 'Build command', value: projectSnapshot.buildCommand },
        { label: 'Deploy config', value: projectSnapshot.deploymentConfig },
      ].filter(item => item.value)
    : [];

  const StatusIcon = report.status === 'diagnosed' || report.status === 'no-issues' ? CheckCircle2 : report.status === 'partial' ? AlertCircle : HelpCircle;

  return (
    <article aria-label="Diagnosis report" className="animate-fade-in space-y-6">
      <h1 className="sr-only">Diagnosis report</h1>

      {/* Status, then the run as one quiet ledger line of real numbers */}
      <div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
          <StatusIcon aria-hidden className={cn('size-5 shrink-0', report.status === 'diagnosed' || report.status === 'no-issues' ? 'text-low' : 'text-medium')} />
          <span className="font-medium text-fg">{STATUS_LABEL[report.status]}</span>
          {aiUsed && (
            <span className="text-fg-muted">
              {aiMeta ? `${aiMeta.model} (${aiMeta.tier}${aiMeta.cached ? ', cached' : ''})` : 'Gemini'}
            </span>
          )}
        </div>
        <p aria-label="Run summary" className="m-0 mt-2 flex flex-wrap gap-x-6 gap-y-1 font-mono text-sm text-fg-muted tabular-nums">
          <span>{processingMs}ms</span>
          <span>{plural(filesInspected.length, 'file')} read</span>
          {result.rulesRun !== undefined && <span>{plural(result.rulesRun, 'rule')} run</span>}
          <span>{plural(deterministicFindings.length, 'issue')}</span>
        </p>
      </div>

      {notice && (
        <p role="status" className="m-0 flex items-start gap-3 text-sm text-fg-muted">
          <AlertCircle aria-hidden className="mt-0.5 size-4 shrink-0 text-medium" />
          <span>{notice}</span>
        </p>
      )}

      {aiPending && (
        <p role="status" className="m-0 flex items-center gap-3 text-sm text-fg-muted">
          <Loader2 aria-hidden className="size-4 shrink-0 animate-spin-fast" />
          <span>Synthesizing the fix plan with AI. The findings below are final; the explanation will update when it finishes.</span>
        </p>
      )}

      {/* Diagnosis */}
      <Card labelledBy="primary-diagnosis">
        <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-1">
          <Badge tone={toneFor(pd.severity)}>{pd.severity}</Badge>
          <span className="text-sm text-fg-muted">{pd.confidence} confidence</span>
          <Tag>{pd.category}</Tag>
        </div>
        <h2 id="primary-diagnosis" className="mb-2 text-2xl leading-snug font-semibold tracking-tight text-balance text-fg">
          {pd.title}
        </h2>
        <p className="mb-3 max-w-[70ch] text-base text-fg-muted">{pd.summary}</p>
        {pd.whyItFails && (
          <Collapsible.Root>
            <Collapsible.Trigger className="group inline-flex min-h-11 items-center gap-2 rounded-control text-sm font-medium text-fg">
              <span>Why it fails</span>
              <ChevronDown aria-hidden className="size-4 text-fg-muted transition-transform duration-150 group-data-[state=open]:rotate-180" />
            </Collapsible.Trigger>
            <Collapsible.Content>
              <p className="m-0 max-w-[70ch] text-base text-fg-muted">{pd.whyItFails}</p>
            </Collapsible.Content>
          </Collapsible.Root>
        )}
      </Card>

      {hasFixBlock && (filter === 'all' || filter === 'patches') && (
        <Card labelledBy="fix-first-title">
          <SectionTitle id="fix-first-title">{hasFix ? 'Fix first' : 'Check first'}</SectionTitle>
          {rulePatches.length > 0 && (
            <ul className="m-0 flex list-none flex-col gap-8 p-0">
              {rulePatches.map((patch, i) => (
                <PatchItem key={i} patch={patch} />
              ))}
            </ul>
          )}
          {fixCommands.length > 0 && (
            <div className={cn(rulePatches.length > 0 && 'mt-6')}>
              <p className="mb-2 text-sm text-fg-muted">{rulePatches.length > 0 ? 'Then run from the repository root:' : 'Run from the repository root:'}</p>
              <CodeBlock label="Fix commands">{fixCommands.join('\n')}</CodeBlock>
            </div>
          )}
          {checkCommands.length > 0 && (
            <div className={cn(hasFix && 'mt-6')}>
              <p className="mb-2 text-sm text-fg-muted">{hasFix ? 'Then check it:' : 'Run from the repository root:'}</p>
              <CodeBlock label="Check commands">{checkCommands.join('\n')}</CodeBlock>
            </div>
          )}
          {hasFix && <p className="mt-6 mb-0 text-sm text-fg-muted">Review every change before applying it. BuildDoctor does not modify your repository.</p>}
        </Card>
      )}

      {projectSnapshot && (
        <Section labelledBy="snapshot-title">
          <SectionTitle id="snapshot-title">Project snapshot</SectionTitle>
          <dl className="m-0 grid grid-cols-[repeat(auto-fill,minmax(12rem,1fr))] gap-x-6 gap-y-4">
            {snapshotItems.map(item => (
              <div key={item.label}>
                <dt className="text-sm text-fg-muted">{item.label}</dt>
                <dd className="m-0 truncate font-mono text-sm text-fg">{item.value}</dd>
              </div>
            ))}
          </dl>
          {projectSnapshot.lockfiles.length > 0 && <p className="mt-4 mb-0 text-sm text-fg-muted">Lockfiles: {projectSnapshot.lockfiles.join(', ')}</p>}
        </Section>
      )}


      <FilterGroup label="Filter the report" value={filter} onValueChange={setFilter} options={FILTERS} />

      {filter !== 'patches' && filteredEvidence.length > 0 && (
        <Section labelledBy="evidence-title">
          <SectionTitle id="evidence-title">Evidence ({filteredEvidence.length})</SectionTitle>
          <div className="divide-y divide-line">
            {filteredEvidence.map(ev => (
              <EvidenceRow key={ev.id} evidence={ev} />
            ))}
          </div>
        </Section>
      )}

      {showFindings && (
        <Section labelledBy="findings-title">
          <SectionTitle id="findings-title">Deterministic findings ({filteredFindings.length})</SectionTitle>
          <ul className="m-0 list-none divide-y divide-line p-0">
            {filteredFindings.map(finding => (
              <li key={finding.id} className="py-4 first:pt-0 last:pb-0">
                <div className="mb-2 flex flex-wrap items-center gap-x-4 gap-y-1">
                  <Badge tone={toneFor(finding.severity)}>{finding.severity}</Badge>
                  <Tag>{finding.ruleId ?? finding.category}</Tag>
                </div>
                <h3 className="mb-1 text-base font-medium text-fg">{finding.title}</h3>
                <p className="mb-2 max-w-[70ch] text-sm text-fg-muted">{finding.summary}</p>
                {!planTitles.has(finding.title) && <p className="m-0 text-sm text-fg">Fix: {finding.recommendedAction}</p>}
              </li>
            ))}
          </ul>
        </Section>
      )}

      {filter === 'all' && report.contributingFactors.length > 0 && (
        <Section labelledBy="factors-title">
          <SectionTitle id="factors-title">Contributing factors</SectionTitle>
          <ul className="m-0 flex list-none flex-col gap-4 p-0">
            {report.contributingFactors.map((factor, i) => (
              <li key={i} className="flex items-start gap-4">
                <Badge tone={toneFor(factor.severity)} className="min-w-20">
                  {factor.severity}
                </Badge>
                <div>
                  <h3 className="m-0 text-sm font-medium text-fg">{factor.title}</h3>
                  <p className="m-0 text-sm text-fg-muted">{factor.description}</p>
                </div>
              </li>
            ))}
          </ul>
        </Section>
      )}

      {/* Fix: the plan and the patches carry the result, so they get the raised surface */}
      {(filter === 'all' || filter === 'critical' || filter === 'high') && report.repairPlan.length > 0 && (
        <Card labelledBy="plan-title">
          <SectionTitle id="plan-title">Repair plan</SectionTitle>
          <ol className="m-0 flex list-none flex-col gap-6 p-0">
            {report.repairPlan.map(step => (
              <li key={step.order} className="flex items-start gap-4">
                <span aria-hidden className="flex size-8 shrink-0 items-center justify-center rounded-full bg-raised font-mono text-sm text-fg tabular-nums">
                  {step.order}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="mb-1 flex flex-wrap items-center gap-x-4 gap-y-1">
                    <h3 className="m-0 text-base font-medium text-fg">
                      <span className="sr-only">Step {step.order}: </span>
                      {step.title}
                    </h3>
                    <Badge tone={toneFor(step.risk === 'high' ? 'critical' : step.risk === 'medium' ? 'medium' : 'low')}>{step.risk} risk</Badge>
                  </div>
                  <p className="mb-3 max-w-[70ch] text-sm text-fg-muted">{step.description}</p>
                  {(step.commands ?? []).filter(c => !verifiedCommands.includes(c)).length > 0 && (
                    <CodeBlock label={`Commands for step ${step.order}`}>{(step.commands ?? []).filter(c => !verifiedCommands.includes(c)).join('\n')}</CodeBlock>
                  )}
                  <p className="mt-2 mb-0 text-sm text-fg-muted">Expected: {step.expectedOutcome}</p>
                </div>
              </li>
            ))}
          </ol>
        </Card>
      )}

      {(filter === 'all' || filter === 'patches') && modelPatches.length > 0 && (
        <Card labelledBy="patches-title">
          <SectionTitle id="patches-title">AI-suggested patches</SectionTitle>
          <p className="mb-6 text-sm text-fg-muted">A model wrote these and no rule verified them. Check each one before you apply it.</p>
          <ul className="m-0 flex list-none flex-col gap-8 p-0">
            {modelPatches.map((patch, i) => (
              <PatchItem key={i} patch={patch} />
            ))}
          </ul>
        </Card>
      )}


      {filter === 'all' && report.verificationCommands.length > 0 && (
        <Section labelledBy="verify-title">
          <SectionTitle id="verify-title">Verification commands</SectionTitle>
          <ul className="m-0 flex list-none flex-col gap-4 p-0">
            {report.verificationCommands.map((cmd, i) => (
              <li key={i}>
                <p className="mb-1 text-sm text-fg-muted">{cmd.description}</p>
                <CodeBlock label={`Verification command: ${cmd.description}`}>{`$ ${cmd.command}`}</CodeBlock>
                <p className="mt-1 mb-0 text-sm text-fg-muted">Expected: {cmd.expectedOutcome}</p>
              </li>
            ))}
          </ul>
        </Section>
      )}

      {filter === 'all' && report.unresolvedQuestions.length > 0 && (
        <Section labelledBy="questions-title">
          <SectionTitle id="questions-title">Unresolved questions</SectionTitle>
          <ul className="m-0 list-disc pl-5 text-sm leading-7 text-fg-muted">
            {report.unresolvedQuestions.map((q, i) => (
              <li key={i}>{q}</li>
            ))}
          </ul>
        </Section>
      )}
      {filter === 'all' && report.limitations.length > 0 && (
        <Section labelledBy="limits-title">
          <SectionTitle id="limits-title">Limitations</SectionTitle>
          <ul className="m-0 list-disc pl-5 text-sm leading-7 text-fg-muted">
            {report.limitations.map((l, i) => (
              <li key={i}>{l}</li>
            ))}
          </ul>
        </Section>
      )}

      {filter === 'all' && filesInspected.length > 0 && (
        <Section labelledBy="files-title">
          <SectionTitle id="files-title">Files inspected ({filesInspected.length})</SectionTitle>
          <ul className="m-0 flex list-none flex-wrap gap-x-6 gap-y-2 p-0">
            {(showAllInspectedFiles ? filesInspected : filesInspected.slice(0, INSPECTED_FILES_PREVIEW)).map(f => (
              <li key={f}>
                <code className="font-mono text-sm break-all text-fg-muted">{f}</code>
              </li>
            ))}
          </ul>
          {filesInspected.length > INSPECTED_FILES_PREVIEW && (
            <Button className="mt-4" aria-expanded={showAllInspectedFiles} onClick={() => setShowAllInspectedFiles(value => !value)}>
              {showAllInspectedFiles ? 'Show fewer inspected files' : 'Show all inspected files'}
            </Button>
          )}
        </Section>
      )}

      {githubRateLimit && (
        <p className="m-0 flex flex-wrap gap-x-4 gap-y-1 text-sm text-fg-muted">
          <span>
            GitHub API: {githubRateLimit.remaining}/{githubRateLimit.limit} remaining
          </span>
          <span>{githubRateLimit.authenticated ? 'Authenticated' : 'Unauthenticated (60 req/hr limit)'}</span>
          {githubRateLimit.resetAt && <span>Resets: {new Date(githubRateLimit.resetAt).toLocaleTimeString()}</span>}
        </p>
      )}

      <div className="flex flex-wrap gap-3 border-t border-line pt-6">
        <Button variant="primary" onClick={handleCopyMarkdown}>
          {copied ? <Check aria-hidden className="size-4" /> : <Copy aria-hidden className="size-4" />}
          <span>{copied ? 'Copied' : 'Copy Markdown'}</span>
        </Button>
        <Button onClick={handleDownloadJSON}>
          <Download aria-hidden className="size-4" />
          <span>Download JSON</span>
        </Button>
        <Button onClick={onAnalyzeAgain}>
          <RotateCcw aria-hidden className="size-4" />
          <span>Analyze Again</span>
        </Button>
        <Button variant="ghost" onClick={onNewDiagnosis}>
          New diagnosis
        </Button>
      </div>
    </article>
  );
}
