/**
 * Diagnosis pipeline. One function, shared by the streaming (SSE) and JSON transports.
 *
 * Every event is emitted at the moment the work it describes actually finishes:
 * stage "done" events follow real GitHub responses, findings are sent as soon as a rule set has run,
 * and the deterministic report goes out BEFORE the AI call so the user never waits on the model.
 */

import { LIMITS } from './config';
import { fetchRepository, type GitHubFile, type RepoProgress } from './github/client';
import { normalizeBuildLog } from './log-normalizer';
import { runRules } from './rules';
import { analyzeRepoFiles, mergeFindings } from './repo-analysis';
import { buildDeterministicReport, runGeminiDiagnosis } from './gemini';
import type { AiPolicy } from './policy';
import type {
  DiagnoseEvent,
  DiagnoseInput,
  DiagnoseResponse,
  DiagnoseStage,
  GithubRateLimit,
  ProjectSnapshot,
} from './types';

export class PipelineError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status: number = 500,
    public readonly githubRateLimit?: GithubRateLimit
  ) {
    super(message);
    this.name = 'PipelineError';
  }
}

export interface PipelineOptions {
  input: DiagnoseInput;
  repo?: { owner: string; repo: string; ref?: string };
  emit: (event: DiagnoseEvent) => void;
  signal: AbortSignal;
  /** Whether the model may be called for this request. Defaults to allowed. */
  ai?: AiPolicy;
}

function referencedFilesFromLog(log: ReturnType<typeof normalizeBuildLog> | null): Set<string> {
  const referenced = new Set<string>();
  for (const signal of log?.matchedSignals ?? []) {
    const matches = signal.excerpt.match(/['"`]([^'"`\s]+\.[a-z]{1,5})['"`]/g);
    for (const m of matches ?? []) referenced.add(m.replace(/['"`]/g, ''));
  }
  return referenced;
}

function toPipelineError(err: unknown): PipelineError {
  const code = (err as { code?: string }).code;
  const message = (err as Error).message;
  const rateLimit = (err as { rateLimit?: GithubRateLimit }).rateLimit;
  if (code === 'PRIVATE_REPOSITORY_UNSUPPORTED') return new PipelineError(code, 'Private repositories are not supported', 403);
  if (code === 'REPOSITORY_NOT_FOUND') return new PipelineError(code, 'Repository not found or is not public', 404);
  if (code === 'GITHUB_RATE_LIMIT') {
    return new PipelineError(code, 'GitHub API rate limit reached. Provide a GITHUB_TOKEN or wait for the reset.', 429, rateLimit);
  }
  if (code === 'GITHUB_FETCH_FAILED') return new PipelineError(code, 'Failed to fetch repository data', 502, rateLimit);
  return new PipelineError('GITHUB_FETCH_FAILED', `Repository fetch failed: ${message}`, 502, rateLimit);
}

export async function runDiagnosis({ input, repo, emit, signal, ai = { allowed: true } }: PipelineOptions): Promise<DiagnoseResponse> {
  const startedAt = Date.now();
  const elapsed = () => Date.now() - startedAt;
  const stage = (name: DiagnoseStage, status: 'start' | 'done', detail?: string) =>
    emit({ type: 'stage', stage: name, status, elapsedMs: elapsed(), ...(detail ? { detail } : {}) });

  const geminiConfigured = !!process.env.GEMINI_API_KEY;
  const hasLog = !!input.buildLog;
  const stages: DiagnoseStage[] = [
    'input',
    ...(input.buildLog ? (['log'] as const) : []),
    ...(repo ? (['repository', 'tree', 'files'] as const) : []),
    'checks',
    'synthesis',
  ];
  emit({ type: 'plan', stages, elapsedMs: elapsed() });

  stage('input', 'start');
  stage('input', 'done');

  // ── Build log: local work, so its findings go out before any network call ──
  const normalizedLog = input.buildLog ? normalizeBuildLog(input.buildLog) : null;
  if (input.buildLog) {
    stage('log', 'start');
    stage('log', 'done', `${normalizedLog?.matchedSignals.length ?? 0} signal(s) in ${normalizedLog?.originalLineCount ?? 0} lines`);
    const early = runRules({ files: [], log: normalizedLog, snapshot: {} }, { only: 'log', max: Infinity }).findings;
    if (early.length) emit({ type: 'findings', source: 'log', findings: early, elapsedMs: elapsed() });
  }

  // ── Repository ──
  let files: GitHubFile[] = [];
  let repositoryName = input.repositoryUrl ?? 'Unknown';
  let resolvedRef: string | undefined;
  let githubRateLimit: GithubRateLimit | undefined;
  let snapshot: ProjectSnapshot | null = null;
  let repoFindings: ReturnType<typeof mergeFindings> = [];
  let contextHash: string | undefined;
  let repoRulesRun = 0;

  if (repo) {
    stage('repository', 'start');
    try {
      const result = await fetchRepository(
        repo.owner,
        repo.repo,
        input.gitRef ?? repo.ref,
        referencedFilesFromLog(normalizedLog),
        signal,
        (p: RepoProgress) => {
          if (p.stage === 'metadata') {
            emit({ type: 'github', rateLimit: p.rateLimit, elapsedMs: elapsed() });
            stage('repository', 'done', p.fullName);
            stage('tree', 'start');
          } else if (p.stage === 'tree') {
            stage('tree', 'done', `${p.candidates} candidate file(s) of ${p.treeItems}`);
            stage('files', 'start');
          }
        }
      );
      files = result.files;
      repositoryName = result.metadata.fullName;
      resolvedRef = result.resolvedRef;
      githubRateLimit = result.rateLimit;
      stage('files', 'done', `${files.length} file(s)`);
    } catch (err) {
      if ((err as Error).name === 'AbortError') throw err;
      throw toPipelineError(err);
    }

    if (files.length > 0) {
      const analysis = await analyzeRepoFiles(files, repositoryName, resolvedRef);
      snapshot = analysis.snapshot;
      repoFindings = analysis.findings;
      contextHash = analysis.contextHash;
      repoRulesRun = analysis.rulesRun;
      emit({ type: 'snapshot', snapshot, elapsedMs: elapsed() });
      if (repoFindings.length) emit({ type: 'findings', source: 'repo', findings: repoFindings, elapsedMs: elapsed() });
    }
  }

  // ── Deterministic merge ──
  stage('checks', 'start');
  // Re-run log rules now that the snapshot is known, so commands use the project's package manager.
  const logRun = runRules({ files: [], log: normalizedLog, snapshot: snapshot ?? {} }, { only: 'log', max: Infinity });
  const findings = mergeFindings(repoFindings, logRun.findings);
  stage('checks', 'done', `${findings.length} issue(s)`);

  const base = {
    projectSnapshot: snapshot ?? undefined,
    deterministicFindings: findings,
    filesInspected: files.map(f => f.path),
    githubRateLimit,
    contextHash,
    rulesRun: repoRulesRun + logRun.rulesRun,
  };

  // ── AI synthesis ──
  stage('synthesis', 'start');
  let report: DiagnoseResponse['report'];
  let aiUsed = false;
  let aiSynthesisState: DiagnoseResponse['aiSynthesisState'] = 'not-configured';
  let aiMeta: DiagnoseResponse['aiMeta'];

  // A clean repository with no log has nothing to explain. Calling the model would only invite it to invent a problem.
  const nothingToExplain = findings.length === 0 && !hasLog && files.length > 0;

  if (geminiConfigured && !ai.allowed) {
    aiSynthesisState = ai.reason;
    report = buildDeterministicReport(findings, aiSynthesisState, { hasLog, filesInspected: files.length });
    stage('synthesis', 'done', ai.reason === 'skipped' ? 'AI skipped for this request; deterministic report only' : 'AI budget used up; deterministic report only');
  } else if (geminiConfigured && nothingToExplain) {
    aiSynthesisState = 'skipped';
    report = buildDeterministicReport(findings, aiSynthesisState, { hasLog, filesInspected: files.length });
    stage('synthesis', 'done', 'Nothing to explain; no model call made');
  } else if (geminiConfigured) {
    // The user can read the deterministic report now; the model only enriches it.
    emit({
      type: 'preliminary',
      response: {
        ...base,
        report: buildDeterministicReport(findings, 'pending', { hasLog, filesInspected: files.length }),
        aiUsed: false,
        aiSynthesisState: 'pending',
        processingMs: elapsed(),
      },
      elapsedMs: elapsed(),
    });
    try {
      const result = await runGeminiDiagnosis(input, normalizedLog, snapshot, findings, files, signal);
      report = result.report;
      aiUsed = result.usedAI;
      aiSynthesisState = result.state;
      aiMeta = result.meta;
      if (!aiUsed) {
        console.warn('[BuildDoctor] AI synthesis fallback', {
          failureCategory: result.state,
          httpStatus: result.httpStatus,
          model: result.meta?.model,
          parsingFailed: result.parsingFailed,
          evidenceValidationRemoved: result.evidenceValidationRemoved,
        });
      }
    } catch {
      aiSynthesisState = 'provider-error';
      report = buildDeterministicReport(findings, aiSynthesisState, { hasLog, filesInspected: files.length });
    }
    const detail = aiUsed
      ? `${aiMeta?.model ?? 'model'} (${aiMeta?.tier ?? 'fast'}${aiMeta?.cached ? ', cached' : ''}${aiMeta?.fellBack ? ', fell back' : ''})`
      : `AI unavailable (${aiSynthesisState}); deterministic report kept`;
    stage('synthesis', 'done', detail);
  } else {
    report = buildDeterministicReport(findings, 'not-configured', { hasLog, filesInspected: files.length });
    stage('synthesis', 'done', 'AI not configured; deterministic report only');
  }

  const response: DiagnoseResponse = {
    ...base,
    report,
    aiUsed,
    aiSynthesisState,
    aiMeta,
    processingMs: elapsed(),
  };

  if (JSON.stringify(response).length > LIMITS.RESPONSE_MAX_BYTES) {
    throw new PipelineError('RESPONSE_TOO_LARGE', 'Diagnosis response is too large to return safely', 500);
  }

  emit({ type: 'complete', response, elapsedMs: elapsed() });
  return response;
}
