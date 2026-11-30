'use client';

import { useCallback, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ChevronDown,
  Copy,
  Download,
  HelpCircle,
  RotateCcw,
  Sparkles,
} from 'lucide-react';
import { Collapsible } from 'radix-ui';
import type { DiagnoseInput, DiagnoseResponse, ReportFilter } from '@/lib/types';
import { generateMarkdownReport } from '@/lib/export';
import { cn } from '@/lib/cn';
import { Badge, toneFor } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, SectionTitle } from '@/components/ui/card';
import { CodeBlock, DiffBlock } from '@/components/ui/code-block';
import { FilterGroup } from '@/components/ui/filter-group';

interface Props {
  input: DiagnoseInput;
  result: DiagnoseResponse;
  onNewDiagnosis: () => void;
  onAnalyzeAgain: () => void;
  /** True while AI synthesis is still running and `result` is the deterministic report. */
  aiPending?: boolean;
}

const FILTERS: ReadonlyArray<{ value: ReportFilter; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'critical', label: 'Critical' },
  { value: 'high', label: 'High' },
  { value: 'medium', label: 'Medium' },
  { value: 'low', label: 'Low' },
  { value: 'log-evidence', label: 'Log Evidence' },
  { value: 'repository-evidence', label: 'Repo Evidence' },
  { value: 'patches', label: 'Patches' },
];

const SEVERITY_FILTERS = new Set<ReportFilter>(['critical', 'high', 'medium', 'low']);
const INSPECTED_FILES_PREVIEW = 10;

/** Evidence rows expand in place. A real button, so keyboard and screen reader users can open them. */
function EvidenceRow({ evidence }: { evidence: DiagnoseResponse['report']['evidence'][number] }) {
  const [open, setOpen] = useState(false);
  return (
    <Collapsible.Root open={open} onOpenChange={setOpen} className="py-3">
      <Collapsible.Trigger className="group flex min-h-11 w-full items-center gap-3 rounded-control text-left">
        <Badge tone={evidence.source === 'build-log' ? 'info' : 'medium'}>{evidence.source}</Badge>
        {evidence.file && (
          <span className="min-w-0 flex-1 truncate font-mono text-xs text-fg-muted">
            {evidence.file}
            {evidence.lineStart ? `:${evidence.lineStart}` : ''}
          </span>
        )}
        <ChevronDown aria-hidden className="ml-auto size-4 shrink-0 text-accent-text transition-transform duration-150 group-data-[state=open]:rotate-180" />
        <span className="sr-only">{open ? 'Collapse evidence' : 'Expand evidence'}</span>
      </Collapsible.Trigger>
      <pre
        tabIndex={0}
        aria-label="Evidence excerpt"
        className={cn(
          'my-2 overflow-auto rounded-control bg-sunken p-2.5 font-mono text-xs break-words whitespace-pre-wrap text-fg',
          open ? 'max-h-none' : 'max-h-20'
        )}
      >
        {evidence.excerpt.slice(0, 500)}
      </pre>
      <p className="m-0 text-sm text-fg-muted">{evidence.explanation}</p>
    </Collapsible.Root>
  );
}

export default function ReportView({ input, result, onNewDiagnosis, onAnalyzeAgain, aiPending = false }: Props) {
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
        { label: 'Package Manager', value: projectSnapshot.packageManager && projectSnapshot.packageManager + (projectSnapshot.packageManagerVersion ? ' ' + projectSnapshot.packageManagerVersion : '') },
        { label: 'Language', value: projectSnapshot.primaryLanguage },
        { label: 'Node Required', value: projectSnapshot.nodeVersionRequirement },
        { label: 'TypeScript', value: projectSnapshot.typescriptUsage ? 'Yes' : 'No' },
        { label: 'Monorepo', value: projectSnapshot.isMonorepo ? 'Yes' : 'No' },
        { label: 'Build Command', value: projectSnapshot.buildCommand },
        { label: 'Deploy Config', value: projectSnapshot.deploymentConfig },
      ].filter(item => item.value)
    : [];

  const StatusIcon = report.status === 'diagnosed' ? CheckCircle2 : report.status === 'partial' ? AlertCircle : HelpCircle;

  return (
    <article aria-label="Diagnosis report" className="animate-fade-in space-y-4">
      <h1 className="sr-only">Diagnosis report</h1>
      {/* Status */}
      <div
        className={cn(
          'flex flex-wrap items-center gap-3 rounded-card border px-4 py-3.5',
          report.status === 'diagnosed' ? 'border-low/50 bg-low/10' : 'border-medium/50 bg-medium/10'
        )}
      >
        <StatusIcon aria-hidden className={cn('size-5 shrink-0', report.status === 'diagnosed' ? 'text-low' : 'text-medium')} />
        <div className="min-w-0 flex-1">
          <span className={cn('text-base font-semibold', report.status === 'diagnosed' ? 'text-low' : 'text-medium')}>
            {report.status === 'diagnosed' ? 'Diagnosis complete' : report.status === 'partial' ? 'Partial diagnosis' : 'Insufficient evidence'}
          </span>
          {aiUsed && (
            <span className="ml-3 inline-flex items-center gap-1 text-sm text-accent-text">
              <Sparkles aria-hidden className="size-3.5" />
              <span>
                AI analysis ({aiMeta ? `${aiMeta.model}, ${aiMeta.tier}${aiMeta.cached ? ', cached' : ''}` : 'Gemini'})
              </span>
            </span>
          )}
        </div>
        <span className="font-mono text-sm text-fg-muted">{processingMs}ms</span>
      </div>

      {aiPending && (
        <div role="status" className="rounded-card border border-line-strong bg-accent/10 px-4 py-3 text-sm text-fg">
          Synthesizing the fix plan with AI. The findings below are final; the explanation will update when it finishes.
        </div>
      )}

      {/* Primary diagnosis */}
      <Card labelledBy="primary-diagnosis">
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <Badge tone={toneFor(pd.severity)}>{pd.severity}</Badge>
          <Badge tone="neutral">{pd.confidence} confidence</Badge>
          <Badge tone="neutral" className="font-mono normal-case">
            {pd.category}
          </Badge>
        </div>
        <h2 id="primary-diagnosis" className="mb-2 text-xl leading-snug font-bold text-balance text-fg">
          {pd.title}
        </h2>
        <p className="mb-3 max-w-[70ch] text-base text-fg-muted">{pd.summary}</p>
        {pd.whyItFails && (
          <Collapsible.Root>
            <Collapsible.Trigger className="group inline-flex min-h-11 items-center gap-2 rounded-control text-sm font-semibold text-accent-text">
              <span>Why it fails</span>
              <ChevronDown aria-hidden className="size-4 transition-transform duration-150 group-data-[state=open]:rotate-180" />
            </Collapsible.Trigger>
            <Collapsible.Content>
              <p className="m-0 max-w-[70ch] text-base text-fg-muted">{pd.whyItFails}</p>
            </Collapsible.Content>
          </Collapsible.Root>
        )}
      </Card>

      {/* Snapshot */}
      {projectSnapshot && (
        <Card labelledBy="snapshot-title">
          <SectionTitle id="snapshot-title">Project Snapshot</SectionTitle>
          <dl className="m-0 grid grid-cols-[repeat(auto-fill,minmax(11rem,1fr))] gap-2">
            {snapshotItems.map(item => (
              <div key={item.label} className="rounded-control bg-raised px-3 py-2">
                <dt className="text-xs text-fg-muted">{item.label}</dt>
                <dd className="m-0 truncate font-mono text-sm text-fg">{item.value}</dd>
              </div>
            ))}
          </dl>
          {projectSnapshot.lockfiles.length > 0 && <p className="mt-3 mb-0 text-sm text-fg-muted">Lockfiles: {projectSnapshot.lockfiles.join(', ')}</p>}
        </Card>
      )}

      <FilterGroup label="Filter the report" value={filter} onValueChange={setFilter} options={FILTERS} />

      {/* Evidence */}
      {filter !== 'patches' && filteredEvidence.length > 0 && (
        <Card labelledBy="evidence-title">
          <SectionTitle id="evidence-title">Evidence ({filteredEvidence.length})</SectionTitle>
          <div className="divide-y divide-line">
            {filteredEvidence.map(ev => (
              <EvidenceRow key={ev.id} evidence={ev} />
            ))}
          </div>
        </Card>
      )}

      {/* Deterministic findings */}
      {showFindings && (
        <Card labelledBy="findings-title">
          <SectionTitle id="findings-title">Deterministic Findings ({filteredFindings.length})</SectionTitle>
          <ul className="m-0 list-none divide-y divide-line p-0">
            {filteredFindings.map(finding => (
              <li key={finding.id} className="py-3 first:pt-0 last:pb-0">
                <div className="mb-1.5 flex flex-wrap items-center gap-2">
                  <Badge tone={toneFor(finding.severity)}>{finding.severity}</Badge>
                  <span className="font-mono text-xs text-fg-muted">{finding.ruleId ?? finding.category}</span>
                </div>
                <h3 className="mb-1 text-base font-semibold text-fg">{finding.title}</h3>
                <p className="mb-1.5 max-w-[70ch] text-sm text-fg-muted">{finding.summary}</p>
                <p className="m-0 text-sm text-accent-text">Fix: {finding.recommendedAction}</p>
                {finding.commands && finding.commands.length > 0 && (
                  <CodeBlock label={`Fix commands for ${finding.title}`} tone="command" className="mt-2">
                    {finding.commands.join('\n')}
                  </CodeBlock>
                )}
              </li>
            ))}
          </ul>
        </Card>
      )}

      {/* Contributing factors */}
      {filter === 'all' && report.contributingFactors.length > 0 && (
        <Card labelledBy="factors-title">
          <SectionTitle id="factors-title">Contributing Factors</SectionTitle>
          <ul className="m-0 flex list-none flex-col gap-3 p-0">
            {report.contributingFactors.map((factor, i) => (
              <li key={i} className="flex items-start gap-3">
                <Badge tone={toneFor(factor.severity)}>{factor.severity}</Badge>
                <div>
                  <h3 className="m-0 text-sm font-semibold text-fg">{factor.title}</h3>
                  <p className="m-0 text-sm text-fg-muted">{factor.description}</p>
                </div>
              </li>
            ))}
          </ul>
        </Card>
      )}

      {/* Repair plan */}
      {(filter === 'all' || filter === 'critical' || filter === 'high') && report.repairPlan.length > 0 && (
        <Card labelledBy="plan-title">
          <SectionTitle id="plan-title">Repair Plan</SectionTitle>
          <ol className="m-0 flex list-none flex-col gap-5 p-0">
            {report.repairPlan.map(step => (
              <li key={step.order} className="flex items-start gap-3">
                <span aria-hidden className="flex size-7 shrink-0 items-center justify-center rounded-full bg-accent text-sm font-bold text-on-accent">
                  {step.order}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="mb-1 flex flex-wrap items-center gap-2">
                    <h3 className="m-0 text-base font-semibold text-fg">
                      <span className="sr-only">Step {step.order}: </span>
                      {step.title}
                    </h3>
                    <Badge tone={toneFor(step.risk === 'high' ? 'critical' : step.risk === 'medium' ? 'medium' : 'low')}>{step.risk} risk</Badge>
                  </div>
                  <p className="mb-2 max-w-[70ch] text-sm text-fg-muted">{step.description}</p>
                  {step.commands && step.commands.length > 0 && (
                    <CodeBlock label={`Commands for step ${step.order}`} tone="command">
                      {step.commands.join('\n')}
                    </CodeBlock>
                  )}
                  <p className="mt-2 mb-0 text-sm text-fg-muted">Expected: {step.expectedOutcome}</p>
                </div>
              </li>
            ))}
          </ol>
        </Card>
      )}

      {/* Suggested patches */}
      {(filter === 'all' || filter === 'patches') && report.suggestedPatches.length > 0 && (
        <Card labelledBy="patches-title">
          <SectionTitle id="patches-title">Suggested Patches</SectionTitle>
          <p className="mb-4 rounded-control border border-medium/50 bg-medium/10 px-3 py-2 text-sm text-medium">
            Advisory only: review all patches before applying. BuildDoctor does not modify your repository.
          </p>
          <ul className="m-0 flex list-none flex-col gap-6 p-0">
            {report.suggestedPatches.map((patch, i) => (
              <li key={i}>
                <div className="mb-2 flex flex-wrap items-center gap-2">
                  <code className="min-w-0 flex-1 text-sm break-all text-info">{patch.file}</code>
                  <Badge tone={patch.source === 'ai' ? 'medium' : 'low'}>{patch.source === 'ai' ? 'AI-suggested' : 'Verified by rule'}</Badge>
                  <Badge tone="neutral">{patch.confidence} confidence</Badge>
                </div>
                <p className="mb-2 text-sm text-fg-muted">{patch.rationale}</p>
                {patch.label && (
                  <p role="note" className="mb-2 text-sm font-semibold text-medium">
                    {patch.label}
                  </p>
                )}
                {patch.diff ? (
                  <DiffBlock label={`Unified diff for ${patch.file}`} diff={patch.diff} />
                ) : (
                  <div className="flex flex-col gap-2">
                    {patch.before && (
                      <div>
                        <p className="mb-1 text-xs font-semibold text-critical">Before</p>
                        <CodeBlock label={`Before, ${patch.file}`}>{patch.before}</CodeBlock>
                      </div>
                    )}
                    <div>
                      <p className="mb-1 text-xs font-semibold text-low">After</p>
                      <CodeBlock label={`After, ${patch.file}`}>{patch.after}</CodeBlock>
                    </div>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </Card>
      )}

      {/* Verification commands */}
      {filter === 'all' && report.verificationCommands.length > 0 && (
        <Card labelledBy="verify-title">
          <SectionTitle id="verify-title">Verification Commands</SectionTitle>
          <ul className="m-0 flex list-none flex-col gap-4 p-0">
            {report.verificationCommands.map((cmd, i) => (
              <li key={i}>
                <p className="mb-1 text-sm text-fg-muted">{cmd.description}</p>
                <CodeBlock label={`Verification command: ${cmd.description}`} tone="command">
                  {`$ ${cmd.command}`}
                </CodeBlock>
                <p className="mt-1 mb-0 text-sm text-fg-muted">Expected: {cmd.expectedOutcome}</p>
              </li>
            ))}
          </ul>
        </Card>
      )}

      {/* Unresolved questions and limitations */}
      {filter === 'all' && report.unresolvedQuestions.length > 0 && (
        <Card labelledBy="questions-title">
          <SectionTitle id="questions-title">Unresolved Questions</SectionTitle>
          <ul className="m-0 list-disc pl-5 text-sm leading-7 text-fg-muted">
            {report.unresolvedQuestions.map((q, i) => (
              <li key={i}>{q}</li>
            ))}
          </ul>
        </Card>
      )}
      {filter === 'all' && report.limitations.length > 0 && (
        <Card labelledBy="limits-title">
          <SectionTitle id="limits-title">Limitations</SectionTitle>
          <ul className="m-0 list-disc pl-5 text-sm leading-7 text-fg-muted">
            {report.limitations.map((l, i) => (
              <li key={i}>{l}</li>
            ))}
          </ul>
        </Card>
      )}

      {/* Files inspected */}
      {filter === 'all' && filesInspected.length > 0 && (
        <Card labelledBy="files-title">
          <SectionTitle id="files-title">Files Inspected ({filesInspected.length})</SectionTitle>
          <ul className="m-0 flex list-none flex-wrap gap-2 p-0">
            {(showAllInspectedFiles ? filesInspected : filesInspected.slice(0, INSPECTED_FILES_PREVIEW)).map(f => (
              <li key={f}>
                <code className="inline-block rounded-control border border-info/40 bg-info/10 px-2 py-0.5 text-xs break-all text-info">{f}</code>
              </li>
            ))}
          </ul>
          {filesInspected.length > INSPECTED_FILES_PREVIEW && (
            <Button className="mt-3" aria-expanded={showAllInspectedFiles} onClick={() => setShowAllInspectedFiles(value => !value)}>
              {showAllInspectedFiles ? 'Show fewer inspected files' : 'Show all inspected files'}
            </Button>
          )}
        </Card>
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

      {/* Actions */}
      <div className="flex flex-wrap gap-3 border-t border-line pt-4">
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
          + New Diagnosis
        </Button>
      </div>
    </article>
  );
}
