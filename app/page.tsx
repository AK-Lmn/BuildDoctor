'use client';

import { Github } from 'lucide-react';
import BuildDoctorWordmark from '@/components/BuildDoctorWordmark';
import DiagnoseForm from '@/components/DiagnoseForm';
import LoadingState from '@/components/LoadingState';
import ReportView from '@/components/ReportView';
import SampleResult from '@/components/SampleResult';
import { Button } from '@/components/ui/button';
import { useDiagnosis } from '@/components/use-diagnosis';
import { cn } from '@/lib/cn';

export default function HomePage() {
  const { state, submit, cancel, reset, retry } = useDiagnosis();
  const { phase, steps, liveFindings, githubRateLimit, result, aiPending, notice, error, lastInput } = state;

  // The report replaces the progress view as soon as the deterministic report arrives;
  // the AI result then swaps in without leaving the page.
  const isLoading = phase === 'validating' || phase === 'fetching-repository' || phase === 'analyzing';
  const showingReport = phase === 'report' && !!result;
  // The form is the front door, so it gets room for the example beside it. Progress and results read better narrow.
  const showingForm = !isLoading && !showingReport;

  return (
    <div className="min-h-screen bg-canvas">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-50 focus:rounded-control focus:bg-accent focus:px-4 focus:py-3 focus:font-medium focus:text-on-accent"
      >
        Skip to main content
      </a>

      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-line bg-canvas px-4 py-4 sm:px-8">
        <BuildDoctorWordmark size="md" isAnalyzing={isLoading} />
        <Button asChild variant="secondary">
          <a href="https://github.com/AK-Lmn/BuildDoctor" target="_blank" rel="noopener noreferrer">
            <Github aria-hidden className="size-4" />
            <span>Star on GitHub</span>
          </a>
        </Button>
      </header>

      <main id="main-content" className={cn('mx-auto w-full px-4 py-9 sm:px-5', showingForm ? 'max-w-6xl' : 'max-w-4xl')}>
        {isLoading ? (
          <LoadingState
            steps={steps}
            liveFindings={liveFindings}
            repositoryUrl={lastInput?.repositoryUrl}
            platform={lastInput?.platform}
            githubRateLimit={githubRateLimit}
            onCancel={cancel}
          />
        ) : showingReport ? (
          <ReportView input={lastInput!} result={result!} onNewDiagnosis={reset} onAnalyzeAgain={retry} aiPending={aiPending} notice={notice} />
        ) : (
          <div className="grid grid-cols-1 gap-12 lg:grid-cols-[minmax(0,1fr)_26rem] lg:items-start">
            <DiagnoseForm
              onSubmit={submit}
              initialError={phase === 'error' ? error : null}
              onRetry={phase === 'error' ? retry : undefined}
              isSubmitting={isLoading}
            />
            <SampleResult className="lg:sticky lg:top-8" />
          </div>
        )}
      </main>

      <footer className="mt-16 flex flex-wrap items-center justify-between gap-x-6 gap-y-3 border-t border-line bg-canvas px-4 py-6 text-sm text-fg-muted sm:px-8">
        <span>
          BuildDoctor · Built by{' '}
          <a
            href="https://github.com/AK-Lmn"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-11 items-center rounded-control px-2 text-fg underline decoration-line-strong underline-offset-4 transition-colors hover:text-accent-text"
          >
            AK-Lmn
          </a>
        </span>
        <span>Static analysis only. No code executed.</span>
      </footer>
    </div>
  );
}
