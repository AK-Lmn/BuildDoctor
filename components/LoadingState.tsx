'use client';

import { CheckCircle2, GitBranch, Loader2, ShieldCheck } from 'lucide-react';
import BuildDoctorMark from './BuildDoctorMark';
import { Badge, toneFor } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/cn';
import { STAGE_LABELS } from '@/lib/stages';
import type { DeterministicFinding } from '@/lib/types';
import type { StepState } from './use-diagnosis';

interface Props {
  /** Real pipeline steps, driven by server events. */
  steps: StepState[];
  liveFindings: DeterministicFinding[];
  repositoryUrl?: string;
  platform?: string;
  hasGithubAuth: boolean;
  onCancel: () => void;
}

function formatDuration(ms: number): string {
  return ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`;
}

export default function LoadingState({ steps, liveFindings, repositoryUrl, platform, hasGithubAuth, onCancel }: Props) {
  const done = steps.filter(step => step.status === 'done').length;

  return (
    <div role="status" aria-live="polite" aria-label="Analyzing build failure" className="mx-auto my-12 max-w-xl animate-fade-in text-center">
      <div className="mb-8 flex flex-col items-center gap-4">
        <BuildDoctorMark size={64} isAnalyzing />
        <h1 className="text-2xl font-bold tracking-tight text-fg">Diagnosing build failure</h1>
        <p className="m-0 text-sm text-fg-muted">
          {steps.length === 0 ? 'Connecting' : `Step ${Math.min(done + 1, steps.length)} of ${steps.length}`}
        </p>
      </div>

      <ol className="relative mb-6 list-none overflow-hidden rounded-card border border-line bg-surface p-5 text-left shadow-card">
        <div aria-hidden className="absolute inset-x-0 top-0 h-0.5 animate-scan bg-accent shadow-[0_0_12px_var(--color-accent)]" />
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
                'flex items-center gap-3 py-2 font-mono text-sm transition-colors duration-200',
                isDone && 'text-low',
                isActive && 'text-fg',
                step.status === 'pending' && 'text-fg-muted'
              )}
            >
              <span className="flex size-5 shrink-0 items-center justify-center">
                {isDone ? (
                  <CheckCircle2 aria-hidden className="size-4" />
                ) : isActive ? (
                  <Loader2 aria-hidden className="size-4 animate-spin-fast text-accent-text" />
                ) : (
                  <span aria-hidden className="size-1.5 rounded-full bg-fg-muted" />
                )}
              </span>
              <span className={cn('flex-1', isActive && 'font-semibold')}>
                {label}
                {isDone && step.detail && <span className="ml-2 font-normal text-fg-muted">{step.detail}</span>}
              </span>
              {isDone && step.durationMs !== undefined && <span className="text-xs text-fg-muted">{formatDuration(step.durationMs)}</span>}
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
                <Badge tone={toneFor(finding.severity)} className="min-w-20 justify-center">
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
          <span className="inline-flex max-w-56 items-center gap-1.5 truncate rounded-full border border-line-strong px-3 py-1 text-accent-text">
            <GitBranch aria-hidden className="size-3.5 shrink-0" />
            <span className="truncate">{repositoryUrl.replace('https://github.com/', '')}</span>
          </span>
        )}
        {platform && <span className="rounded-full border border-line px-3 py-1 text-fg-muted">{platform}</span>}
        <span className={cn('inline-flex items-center gap-1.5 rounded-full border border-line px-3 py-1', hasGithubAuth ? 'text-low' : 'text-fg-muted')}>
          <ShieldCheck aria-hidden className="size-3.5" />
          <span>GitHub: {hasGithubAuth ? 'authenticated' : 'public rate limit'}</span>
        </span>
      </div>

      <Button variant="secondary" pill onClick={onCancel} aria-label="Cancel analysis">
        Cancel
      </Button>
    </div>
  );
}
