'use client';

import { CheckCircle2, GitBranch, Loader2, ShieldCheck } from 'lucide-react';
import BuildDoctorMark from './BuildDoctorMark';
import { Badge, toneFor } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/cn';
import { STAGE_LABELS } from '@/lib/stages';
import type { DeterministicFinding, GithubRateLimit } from '@/lib/types';
import type { StepState } from './use-diagnosis';

interface Props {
  /** Real pipeline steps, driven by server events. */
  steps: StepState[];
  liveFindings: DeterministicFinding[];
  repositoryUrl?: string;
  platform?: string;
  /** GitHub's reported limit. Shown only once known, so a log-only run never mentions GitHub. */
  githubRateLimit?: GithubRateLimit;
  onCancel: () => void;
}

function formatDuration(ms: number): string {
  return ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`;
}

export default function LoadingState({ steps, liveFindings, repositoryUrl, platform, githubRateLimit, onCancel }: Props) {
  const done = steps.filter(step => step.status === 'done').length;

  return (
    <div role="status" aria-live="polite" aria-label="Analyzing build failure" className="mx-auto my-12 max-w-xl animate-fade-in text-center">
      <div className="mb-8 flex flex-col items-center gap-4">
        <BuildDoctorMark size={64} isAnalyzing />
        <h1 className="text-2xl font-semibold tracking-tight text-fg">Diagnosing build failure</h1>
        <p className="m-0 text-sm text-fg-muted">
          {steps.length === 0 ? 'Connecting' : `Step ${Math.min(done + 1, steps.length)} of ${steps.length}`}
        </p>
      </div>

      <ol className="mb-6 list-none rounded-card border border-line bg-surface p-5 text-left">
        {steps.map(step => {
          const isDone = step.status === 'done';
          const isActive = step.status === 'active';
          const label = isDone ? STAGE_LABELS[step.stage].done : STAGE_LABELS[step.stage].active;
          return (
            <li
              key={step.stage}
              data-status={step.status}
              aria-current={isActive ? 'step' : undefined}
              className={cn(
                'flex items-center gap-3 py-2 text-sm transition-colors duration-200',
                isDone || isActive ? 'text-fg' : 'text-fg-muted'
              )}
            >
              <span className="flex size-5 shrink-0 items-center justify-center">
                {isDone ? (
                  <CheckCircle2 aria-hidden className="size-4 text-low" />
                ) : isActive ? (
                  <Loader2 aria-hidden className="size-4 animate-spin-fast" />
                ) : (
                  <span aria-hidden className="size-2 rounded-full bg-fg-muted" />
                )}
              </span>
              <span className={cn('flex-1', isActive && 'font-medium')}>
                {label}
                {isDone && step.detail && <span className="ml-2 font-normal text-fg-muted">{step.detail}</span>}
              </span>
              {isDone && step.durationMs !== undefined && <span className="font-mono text-xs text-fg-muted tabular-nums">{formatDuration(step.durationMs)}</span>}
            </li>
          );
        })}
      </ol>

      {liveFindings.length > 0 && (
        <div aria-live="polite" className="mb-6 text-left">
          <p className="mb-2 text-sm text-fg-muted">
            {liveFindings.length} issue{liveFindings.length === 1 ? '' : 's'} found so far
          </p>
          <ul className="m-0 flex list-none flex-col gap-2 p-0">
            {liveFindings.map(finding => (
              <li key={finding.id} className="flex items-baseline gap-3 text-sm text-fg">
                <Badge tone={toneFor(finding.severity)} className="min-w-20">
                  {finding.severity}
                </Badge>
                <span>{finding.title}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="mb-6 flex flex-wrap justify-center gap-2 font-mono text-xs">
        {repositoryUrl && (
          <span className="inline-flex max-w-56 items-center gap-2 truncate rounded-full border border-line px-3 py-1 text-fg-muted">
            <GitBranch aria-hidden className="size-4 shrink-0" />
            <span className="truncate">{repositoryUrl.replace('https://github.com/', '')}</span>
          </span>
        )}
        {platform && <span className="rounded-full border border-line px-3 py-1 text-fg-muted">{platform}</span>}
        {githubRateLimit && (
          <span className="inline-flex items-center gap-2 rounded-full border border-line px-3 py-1 text-fg-muted tabular-nums">
            <ShieldCheck aria-hidden className="size-4" />
            <span>
              GitHub: {githubRateLimit.authenticated ? 'authenticated' : 'public limit'}, {githubRateLimit.remaining.toLocaleString('en-US')} of{' '}
              {githubRateLimit.limit.toLocaleString('en-US')} left
            </span>
          </span>
        )}
      </div>

      <Button variant="secondary" pill onClick={onCancel} aria-label="Cancel analysis">
        Cancel
      </Button>
    </div>
  );
}
