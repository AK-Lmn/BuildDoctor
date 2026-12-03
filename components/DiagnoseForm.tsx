'use client';

import { useState, useRef, useCallback } from 'react';
import { AlertTriangle, ChevronDown, Info, Play, RotateCcw, Upload } from 'lucide-react';
import { Collapsible } from 'radix-ui';
import type { DiagnoseInput, Platform } from '@/lib/types';
import { LIMITS, PLATFORMS, ALLOWED_UPLOAD_EXTENSIONS } from '@/lib/config';
import { Button } from '@/components/ui/button';
import { Field, TextArea, TextInput } from '@/components/ui/field';
import { Select } from '@/components/ui/select';

interface Props {
  onSubmit: (input: DiagnoseInput) => void;
  onRetry?: () => void;
  initialError?: string | null;
  isSubmitting?: boolean;
}

// ── Example cases ─────────────────────────────────────────────────────────────

const EXAMPLES = [
  {
    label: 'Next.js module not found',
    repositoryUrl: 'https://github.com/vercel/next.js',
    platform: 'vercel' as Platform,
    buildLog: `info  - Need to disable some ESLint rules? Learn more here: https://nextjs.org/docs/pages/api-reference/next.config/eslint\nerror - ./app/components/Header.tsx\nModule not found: Can't resolve '@/components/layout/Header'\nimport { Header } from '@/components/layout/Header'\n\nError: Module not found: Can't resolve '@/components/layout/Header'\n  > 1 | import { Header } from '@/components/layout/Header'\n    2 | \n\n./pages/_app.tsx\nExport encountered an error.`,
  },
  {
    label: 'npm peer dep conflict',
    repositoryUrl: '',
    platform: 'github-actions' as Platform,
    buildLog: `npm ERR! code ERESOLVE\nnpm ERR! ERESOLVE unable to resolve dependency tree\nnpm ERR! \nnpm ERR! While resolving: my-app@1.0.0\nnpm ERR! Found: react@18.2.0\nnpm ERR! node_modules/react\nnpm ERR!   react@"^18.2.0" from the root project\nnpm ERR! \nnpm ERR! Could not resolve dependency:\nnpm ERR! peer react@"^17.0.0" from some-library@2.0.0\nnpm ERR! node_modules/some-library\nnpm ERR!   some-library@"^2.0.0" from the root project\nnpm ERR! \nnpm ERR! Fix the upstream dependency conflict, or retry\nnpm ERR! this command with --force or --legacy-peer-deps`,
  },
  {
    label: 'TypeScript build failure',
    repositoryUrl: '',
    platform: 'vercel' as Platform,
    buildLog: `$ tsc --noEmit\nsrc/app/page.tsx(12,25): error TS2339: Property 'title' does not exist on type 'PageProps'\nsrc/app/page.tsx(18,5): error TS2345: Argument of type 'string | undefined' is not assignable to parameter of type 'string'\nsrc/components/Layout.tsx(7,10): error TS2305: Module '"../lib/types"' has no exported member 'LayoutProps'\nFound 3 errors in 2 files.\n\nError: Command "tsc --noEmit" exited with 1`,
  },
  {
    label: 'Vercel function timeout',
    repositoryUrl: '',
    platform: 'vercel' as Platform,
    buildLog: `[2024-01-15T10:23:45.123Z] Function invocation failed\nError: FUNCTION_INVOCATION_TIMEOUT\nTask timed out after 10.00 seconds\nat /var/task/.next/server/app/api/process/route.js:1:2341\n\nFunction: api/process\nDuration: 10000ms\nMax duration: 10000ms`,
  },
  {
    label: 'Missing environment variable',
    repositoryUrl: '',
    platform: 'netlify' as Platform,
    buildLog: `Build command: npm run build\n> next build\n\n TypeError: Cannot read properties of undefined (reading 'startsWith')\n    at processUrl (src/lib/api.ts:23:15)\n\nError: process.env.API_BASE_URL is undefined\nEnvironment variable API_BASE_URL is not set.\nMake sure to add it in your Netlify environment settings.\n\nFailed during stage 'building site': Build script returned non-zero exit code: 1`,
  },
  {
    label: 'Lockfile / package manager mismatch',
    repositoryUrl: '',
    platform: 'github-actions' as Platform,
    buildLog: `Run npm ci\nnpm warn config The --legacy-peer-deps flag was set.\nnpm error code EUSAGE\nnpm error \nnpm error \`npm ci\` can only install packages when your package.json and package-lock.json or npm-shrinkwrap.json are in sync.\nnpm error Invalid: lock file's react@18.2.0 does not satisfy react@^17.0.0 from package.json\nnpm error \nnpm error Try making a new package-lock.json:\nnpm error   npm install\nnpm error \nnpm error A complete log of this run can be found in: /home/runner/.npm/_logs/2024-01-15T10_23_45_000Z-debug-0.log\nError: Process completed with exit code 1.`,
  },
];

// ── Component ─────────────────────────────────────────────────────────────────

function friendlyError(message: string): string {
  if (message.includes('Failed to fetch')) return 'Unable to reach the GitHub repository. Check that the link is public and accessible.';
  if (message.includes('rate limit')) return 'GitHub rate limit reached. Please wait a few moments or paste your build log directly.';
  return message;
}

export default function DiagnoseForm({ onSubmit, onRetry, initialError, isSubmitting }: Props) {
  const [repositoryUrl, setRepositoryUrl] = useState('');
  const [gitRef, setGitRef] = useState('');
  const [platform, setPlatform] = useState<Platform>('local');
  const [buildLog, setBuildLog] = useState('');
  const [projectContext, setProjectContext] = useState('');
  const [uploadError, setUploadError] = useState('');
  const [validationErrors, setValidationErrors] = useState<Record<string, string>>({});
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const validate = useCallback(() => {
    const errors: Record<string, string> = {};
    if (!repositoryUrl && !buildLog) {
      errors.repositoryUrl = 'Provide a repository URL, a build log, or both.';
    }
    if (repositoryUrl && !repositoryUrl.startsWith('https://github.com/')) {
      errors.repositoryUrl = 'Must be a public GitHub repository URL (https://github.com/...)';
    }
    if (buildLog && buildLog.length > LIMITS.BUILD_LOG_MAX_CHARS) {
      errors.buildLog = `Build log exceeds ${(LIMITS.BUILD_LOG_MAX_CHARS / 1000).toFixed(0)}K character limit`;
    }
    if (gitRef && gitRef.length > LIMITS.GIT_REF_MAX_CHARS) {
      errors.gitRef = `Git ref exceeds ${LIMITS.GIT_REF_MAX_CHARS} character limit`;
    }
    return errors;
  }, [repositoryUrl, buildLog, gitRef]);

  const handleSubmit = useCallback((e: React.FormEvent) => {
    e.preventDefault();
    const errors = validate();
    setValidationErrors(errors);
    if (Object.keys(errors).length > 0) return;

    onSubmit({
      repositoryUrl: repositoryUrl || undefined,
      gitRef: gitRef || undefined,
      buildLog: buildLog || undefined,
      projectContext: projectContext || undefined,
      platform,
    });
  }, [validate, onSubmit, repositoryUrl, gitRef, buildLog, projectContext, platform]);

  const handleFileUpload = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadError('');

    const ext = '.' + (file.name.split('.').pop() ?? '');
    if (!ALLOWED_UPLOAD_EXTENSIONS.includes(ext as '.txt' | '.log')) {
      setUploadError(`Unsupported file type "${ext}". Only .txt and .log files are allowed.`);
      return;
    }
    if (file.size > LIMITS.UPLOAD_MAX_BYTES) {
      setUploadError(`File too large (${(file.size / 1024).toFixed(0)} KB). Maximum is ${(LIMITS.UPLOAD_MAX_BYTES / 1024).toFixed(0)} KB.`);
      return;
    }

    const reader = new FileReader();
    reader.onload = ev => {
      const text = ev.target?.result;
      if (typeof text === 'string') setBuildLog(text.slice(0, LIMITS.BUILD_LOG_MAX_CHARS));
    };
    reader.readAsText(file, 'utf-8');
  }, []);

  const loadExample = useCallback((ex: typeof EXAMPLES[0]) => {
    setRepositoryUrl(ex.repositoryUrl);
    setPlatform(ex.platform);
    setBuildLog(ex.buildLog);
    setGitRef('');
    setProjectContext('');
    setValidationErrors({});
    setUploadError('');
  }, []);

  return (
    <div className="animate-fade-in">
      <div className="mb-8 pt-2">
        <h1 className="mb-3 max-w-[22ch] text-[clamp(2rem,6vw,3.5rem)] leading-[1.05] font-medium tracking-[-0.03em] text-balance text-fg">
          Turn build failures into a fix plan
        </h1>
        <p className="m-0 max-w-[60ch] text-base text-fg-muted">
          Add a public GitHub repo or paste a build log to find where it failed and get a fix.
        </p>
      </div>

      {initialError && (
        <div
          role="alert"
          className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-card border border-line-strong bg-surface px-4 py-4"
        >
          <div className="flex min-w-56 flex-1 items-start gap-3 text-sm">
            <AlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0 text-critical" />
            <p className="m-0 text-fg">
              <span className="font-medium text-critical">Couldn&apos;t complete diagnosis.</span>{' '}
              <span className="text-fg-muted">{friendlyError(initialError)}</span>
            </p>
          </div>
          {onRetry && (
            <Button variant="secondary" onClick={onRetry}>
              <RotateCcw aria-hidden className="size-4" />
              <span>Try again</span>
            </Button>
          )}
        </div>
      )}

      <form onSubmit={handleSubmit} noValidate aria-label="Build failure diagnosis form">
        <div className="flex flex-col gap-6 rounded-card border border-line bg-surface p-5 sm:p-8">
          <Field
            id="repo-url"
            label="Repository URL"
            note="public GitHub only"
            hint="Only public repositories are supported. No private repos or GitHub Enterprise."
            error={validationErrors.repositoryUrl}
          >
            <TextInput
              id="repo-url"
              type="url"
              value={repositoryUrl}
              onChange={e => setRepositoryUrl(e.target.value)}
              placeholder="https://github.com/owner/repository"
              maxLength={LIMITS.REPO_URL_MAX_CHARS}
              autoComplete="off"
              spellCheck={false}
              aria-describedby={['repo-url-hint', validationErrors.repositoryUrl && 'repo-url-error'].filter(Boolean).join(' ')}
              aria-invalid={!!validationErrors.repositoryUrl}
            />
          </Field>

          <Field
            id="build-log"
            label="Build Log"
            note="paste output or upload file"
            hint="Remove sensitive credentials before submitting. Automatic redaction reduces risk but is not guaranteed."
            error={validationErrors.buildLog}
            aside={
              <div className="flex items-center gap-3">
                {buildLog && (
                  <span className="font-mono text-xs text-fg-muted">
                    {buildLog.length.toLocaleString()} / {LIMITS.BUILD_LOG_MAX_CHARS.toLocaleString()} chars
                  </span>
                )}
                <Button variant="secondary" aria-controls="log-file-input" onClick={() => fileInputRef.current?.click()}>
                  <Upload aria-hidden className="size-4" />
                  <span>Upload log</span>
                </Button>
                <input
                  id="log-file-input"
                  ref={fileInputRef}
                  type="file"
                  accept=".txt,.log"
                  onChange={handleFileUpload}
                  className="hidden"
                  aria-label="Upload build log file"
                  tabIndex={-1}
                />
              </div>
            }
          >
            <TextArea
              id="build-log"
              value={buildLog}
              onChange={e => setBuildLog(e.target.value)}
              placeholder="Paste build output or error log..."
              maxLength={LIMITS.BUILD_LOG_MAX_CHARS}
              rows={8}
              spellCheck={false}
              aria-describedby={['build-log-hint', validationErrors.buildLog && 'build-log-error'].filter(Boolean).join(' ')}
              aria-invalid={!!validationErrors.buildLog}
              className="min-h-44 font-mono text-sm"
            />
            {uploadError && (
              <p role="alert" className="text-sm font-medium text-critical">
                {uploadError}
              </p>
            )}
          </Field>

          <Field id="platform" label="Deployment Platform">
            <Select id="platform" value={platform} onValueChange={value => setPlatform(value as Platform)} options={PLATFORMS} />
          </Field>

          <Collapsible.Root open={advancedOpen} onOpenChange={setAdvancedOpen}>
            <Collapsible.Trigger className="group inline-flex min-h-11 items-center gap-2 rounded-control text-sm font-medium text-fg">
              <ChevronDown aria-hidden className="size-4 text-fg-muted transition-transform duration-150 group-data-[state=closed]:-rotate-90" />
              <span>Advanced options</span>
              <span className="font-normal text-fg-muted">branch, tag, commit, project context</span>
            </Collapsible.Trigger>
            <Collapsible.Content className="flex flex-col gap-6 pt-4">
              <Field id="git-ref" label="Branch, Tag, or Commit" note="optional" error={validationErrors.gitRef}>
                <TextInput
                  id="git-ref"
                  type="text"
                  value={gitRef}
                  onChange={e => setGitRef(e.target.value)}
                  placeholder="main, v1.2.0, abc1234..."
                  maxLength={LIMITS.GIT_REF_MAX_CHARS}
                  spellCheck={false}
                  aria-invalid={!!validationErrors.gitRef}
                />
              </Field>

              <Field id="project-context" label="Project Context" note="optional additional context">
                <TextArea
                  id="project-context"
                  value={projectContext}
                  onChange={e => setProjectContext(e.target.value)}
                  placeholder="Any additional context: recent changes, previous working state, steps tried..."
                  rows={3}
                  maxLength={LIMITS.PROJECT_CONTEXT_MAX_CHARS}
                  className="min-h-20"
                />
              </Field>
            </Collapsible.Content>
          </Collapsible.Root>

          <div className="flex flex-wrap items-center justify-between gap-4 border-t border-line pt-5">
            <p className="m-0 flex items-center gap-2 text-sm text-fg-muted">
              <Info aria-hidden className="size-4 shrink-0" />
              <span>Static analysis only. No code is executed.</span>
            </p>
            <Button type="submit" variant="primary" loading={isSubmitting} className="ml-auto px-7 text-base">
              {!isSubmitting && <Play aria-hidden className="size-4 fill-current" />}
              <span>{isSubmitting ? 'Analyzing...' : 'Diagnose'}</span>
            </Button>
          </div>
        </div>

        <div className="mt-6 flex flex-col gap-3">
          <h2 className="m-0 text-sm font-medium text-fg-muted">Try an example</h2>
          <ul className="m-0 flex list-none flex-wrap gap-2 p-0">
            {EXAMPLES.map(ex => (
              <li key={ex.label}>
                <Button pill onClick={() => loadExample(ex)}>
                  {ex.label}
                </Button>
              </li>
            ))}
          </ul>
        </div>
      </form>
    </div>
  );
}
