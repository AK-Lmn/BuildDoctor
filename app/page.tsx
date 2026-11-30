'use client';

import { Github, Star } from 'lucide-react';
import BuildDoctorWordmark from '@/components/BuildDoctorWordmark';
import DiagnoseForm from '@/components/DiagnoseForm';
import LoadingState from '@/components/LoadingState';
import ReportView from '@/components/ReportView';
import { Button } from '@/components/ui/button';
import { useDiagnosis } from '@/components/use-diagnosis';

export default function HomePage() {
  const { state, submit, cancel, reset, retry } = useDiagnosis();
  const { phase, steps, liveFindings, result, aiPending, error, lastInput } = state;

  // The report replaces the progress view as soon as the deterministic report arrives;
  // the AI result then swaps in without leaving the page.
  const isLoading = phase === 'validating' || phase === 'fetching-repository' || phase === 'analyzing';

  return (
    <div className="min-h-screen bg-canvas">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-50 focus:rounded-control focus:bg-accent focus:px-4 focus:py-3 focus:font-semibold focus:text-on-accent"
      >
        Skip to main content
      </a>

      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-line bg-canvas/90 px-4 py-4 backdrop-blur-lg sm:px-8">
        <BuildDoctorWordmark size="md" isAnalyzing={isLoading} />
        <Button asChild variant="secondary">
          <a href="https://github.com/AK-Lmn/BuildDoctor" target="_blank" rel="noopener noreferrer">
            <Github aria-hidden className="size-4" />
            <span>Star on GitHub</span>
            <Star aria-hidden className="size-3.5 fill-medium text-medium" />
          </a>
        </Button>
      </header>

      <main id="main-content" className="mx-auto w-full max-w-4xl px-4 py-9 sm:px-5">
        {isLoading ? (
          <LoadingState
            steps={steps}
            liveFindings={liveFindings}
            repositoryUrl={lastInput?.repositoryUrl}
            platform={lastInput?.platform}
            hasGithubAuth={false}
            onCancel={cancel}
          />
        ) : phase === 'report' && result ? (
          <ReportView input={lastInput!} result={result} onNewDiagnosis={reset} onAnalyzeAgain={retry} aiPending={aiPending} />
        ) : (
          <DiagnoseForm
            onSubmit={submit}
            initialError={phase === 'error' ? error : null}
            onRetry={phase === 'error' ? retry : undefined}
            isSubmitting={isLoading}
          />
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
