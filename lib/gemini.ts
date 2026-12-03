/**
 * Gemini AI-assisted diagnosis adapter.
 * Server-side only — uses @google/genai SDK.
 */

import { GoogleGenAI } from '@google/genai';
import { z } from 'zod';
import { LIMITS, getGeminiModels } from './config';
import { routeModel } from './model-router';
import { getCache, hashPrompt } from './ai-cache';
import { extractLogExcerpt } from './log-normalizer';
import { DiagnosisReport, DiagnosticCategory, Severity, Confidence } from './types';
import { labelAiPatches, toSuggestedPatches } from './patches';
import type {
  NormalizedLog,
  ProjectSnapshot,
  DeterministicFinding,
  DiagnoseInput,
  AiSynthesisState,
  AiMeta,
} from './types';
import type { GitHubFile } from './github/client';

// ── Schema sent to Gemini ─────────────────────────────────────────────────────

export const AiDiagnosisSchema = z.object({
  primaryDiagnosis: z.object({
    title: z.string(),
    category: DiagnosticCategory,
    severity: Severity,
    confidence: Confidence,
    summary: z.string(),
    whyItFails: z.string(),
  }),
  contributingFactors: z.array(z.object({
    title: z.string(),
    description: z.string(),
    severity: Severity,
  })).optional(),
  repairPlan: z.array(z.object({
    order: z.number(),
    title: z.string(),
    description: z.string(),
    risk: z.enum(['low', 'medium', 'high']),
    files: z.array(z.string()).optional(),
    commands: z.array(z.string()).optional(),
    expectedOutcome: z.string(),
  })).optional(),
  suggestedPatches: z.array(z.object({
    file: z.string(),
    rationale: z.string(),
    before: z.string().optional(),
    after: z.string(),
    confidence: Confidence,
  })).optional(),
  verificationCommands: z.array(z.object({
    command: z.string(),
    description: z.string(),
    expectedOutcome: z.string(),
  })).optional(),
  unresolvedQuestions: z.array(z.string()).optional(),
  limitations: z.array(z.string()).optional(),
});

// JSON Schema uses only the responseJsonSchema subset supported by @google/genai.
export const AiDiagnosisJsonSchema = {
  type: 'object', additionalProperties: false,
  properties: {
    primaryDiagnosis: { type: 'object', additionalProperties: false, required: ['title', 'category', 'severity', 'confidence', 'summary', 'whyItFails'], properties: {
      title: { type: 'string' }, category: { type: 'string', enum: DiagnosticCategory.options }, severity: { type: 'string', enum: Severity.options }, confidence: { type: 'string', enum: Confidence.options }, summary: { type: 'string' }, whyItFails: { type: 'string' },
    }},
    contributingFactors: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['title', 'description', 'severity'], properties: { title: { type: 'string' }, description: { type: 'string' }, severity: { type: 'string', enum: Severity.options } } } },
    repairPlan: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['order', 'title', 'description', 'risk', 'expectedOutcome'], properties: { order: { type: 'number' }, title: { type: 'string' }, description: { type: 'string' }, risk: { type: 'string', enum: ['low', 'medium', 'high'] }, files: { type: 'array', items: { type: 'string' } }, commands: { type: 'array', items: { type: 'string' } }, expectedOutcome: { type: 'string' } } } },
    suggestedPatches: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['file', 'rationale', 'after', 'confidence'], properties: { file: { type: 'string' }, rationale: { type: 'string' }, before: { type: 'string' }, after: { type: 'string' }, confidence: { type: 'string', enum: Confidence.options } } } },
    verificationCommands: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['command', 'description', 'expectedOutcome'], properties: { command: { type: 'string' }, description: { type: 'string' }, expectedOutcome: { type: 'string' } } } },
    unresolvedQuestions: { type: 'array', items: { type: 'string' } }, limitations: { type: 'array', items: { type: 'string' } },
  }, required: ['primaryDiagnosis'],
} as const;

// ── Prompt builder ────────────────────────────────────────────────────────────

function buildPrompt(
  input: DiagnoseInput,
  log: NormalizedLog | null,
  snapshot: ProjectSnapshot | null,
  deterministicFindings: DeterministicFinding[],
  files: GitHubFile[]
): string {
  const logExcerpt = log ? extractLogExcerpt(log, LIMITS.LOG_EXCERPT_MAX_CHARS) : '';

  const repoContext = files
    .slice(0, 10)
    .map(f => `--- FILE: ${f.path} ---\n${f.content.slice(0, 3000)}`)
    .join('\n\n')
    .slice(0, LIMITS.REPO_CONTEXT_MAX_CHARS);

  const deterministicSummary = deterministicFindings
    .map(f => {
      const fix = f.patches?.length ? ` | verified diff available for: ${f.patches.map(p => p.file).join(', ')}` : '';
      const all = [...(f.commands ?? []), ...(f.checkCommands ?? [])];
      const cmds = all.length ? ` | commands: ${all.join(' && ')}` : '';
      return `- [${f.severity.toUpperCase()}] ${f.ruleId ?? f.category}: ${f.title}${fix}${cmds}`;
    })
    .join('\n');
  const repoAnalyzed = files.length > 0;
  const patchPolicy = repoAnalyzed
    ? '- Do NOT output suggestedPatches. Verified patches come from deterministic rules and are attached separately. Your job is to explain why the failure happens, order the repair plan, and flag risks. Do not restate or rewrite the rule diffs.'
    : `- No repository was provided, so no rule could generate a patch. suggestedPatches is optional here: include at most ${LIMITS.PATCHES_MAX} small, conservative suggestions only when the log gives you a concrete file and fix. They will be shown to the user as unverified.`;

  return `You are BuildDoctor, a build-failure diagnostic assistant for JavaScript and TypeScript projects.

IMPORTANT EPISTEMIC RULES:
- Only report findings directly supported by the evidence provided
- Never claim to have run the build or executed any code
- Never invent file paths, line numbers, or package versions
- Never claim a fix is guaranteed to work
- If evidence is insufficient, say so clearly
- Distinguish direct evidence from inference
- Do not suggest deleting lockfiles as the default fix
- Do not recommend --force or --legacy-peer-deps as the primary solution
- Do not recommend disabling TypeScript or ESLint broadly
- Patches are advisory only — label risky ones clearly
${patchPolicy}

PLATFORM: ${input.platform}
REPOSITORY: ${input.repositoryUrl ?? 'Not provided'}
REF: ${input.gitRef ?? 'default branch'}

PROJECT SNAPSHOT:
${snapshot ? JSON.stringify(snapshot, null, 2) : 'Not available'}

DETERMINISTIC FINDINGS (already identified — do not contradict these without strong evidence):
${deterministicSummary || 'None'}

BUILD LOG EXCERPT (redacted):
\`\`\`
${logExcerpt || 'Not provided'}
\`\`\`

REPOSITORY FILES (selected, redacted):
${repoContext || 'Not provided'}

Based on the above evidence, provide a structured diagnosis.

LIMITS:
- evidence: maximum ${LIMITS.EVIDENCE_MAX} items
- repairPlan: maximum 8 steps
- suggestedPatches: ${repoAnalyzed ? 'omit' : `maximum ${LIMITS.PATCHES_MAX} (small diffs only, not full file replacements)`}
- unresolvedQuestions: list what additional information would help
- limitations: list what you cannot determine from the available evidence

Respond with a JSON object matching the DiagnosisReport schema exactly.`;
}

// ── Evidence validation ───────────────────────────────────────────────────────

function normalizeAiResponse(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const report = { ...(value as Record<string, unknown>) };
  for (const field of ['contributingFactors', 'repairPlan', 'suggestedPatches', 'verificationCommands', 'unresolvedQuestions', 'limitations']) {
    if (report[field] === undefined) report[field] = [];
  }
  if (Array.isArray(report.repairPlan)) {
    report.repairPlan = report.repairPlan.map(step => {
      if (!step || typeof step !== 'object') return step;
      const value = { ...(step as Record<string, unknown>) };
      if (typeof value.order === 'string' && /^\d+$/.test(value.order)) value.order = Number(value.order);
      return value;
    });
  }
  return report;
}

/**
 * Patch policy. A repository was analyzed: rules own the patches, AI-authored ones are discarded.
 * Log-only: AI patches are kept but labeled as unverified.
 */
function resolvePatches(report: z.infer<typeof AiDiagnosisSchema>, files: GitHubFile[], findings: DeterministicFinding[]) {
  const rulePatches = toSuggestedPatches(findings);
  const aiPatches = report.suggestedPatches ?? [];
  if (files.length > 0) {
    return { suggestedPatches: rulePatches, removed: aiPatches.length > 0 };
  }
  return {
    suggestedPatches: [...rulePatches, ...labelAiPatches(aiPatches)].slice(0, LIMITS.PATCHES_MAX),
    removed: false,
  };
}

// ── Main adapter ──────────────────────────────────────────────────────────────

export interface GeminiAdapterResult {
  report: z.infer<typeof DiagnosisReport>;
  usedAI: boolean;
  state: AiSynthesisState;
  repairAttempted: boolean;
  httpStatus?: number;
  parsingFailed: boolean;
  evidenceValidationRemoved: boolean;
  /** Which model handled the request and whether it came from cache. Absent when AI is not configured. */
  meta?: AiMeta;
}

interface CachedSynthesis {
  report: z.infer<typeof DiagnosisReport>;
  meta: AiMeta;
  evidenceValidationRemoved: boolean;
}

function createClient(apiKey: string): GoogleGenAI {
  // GEMINI_BASE_URL lets self-hosters route through a proxy or gateway.
  const baseUrl = process.env.GEMINI_BASE_URL;
  return new GoogleGenAI({ apiKey, ...(baseUrl ? { httpOptions: { baseUrl } } : {}) });
}

async function generateJson(ai: GoogleGenAI, model: string, contents: string, timeoutMs: number, signal?: AbortSignal): Promise<unknown> {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const combined = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
  // The installed SDK does not expose an AbortSignal request option, so the race enforces the budget.
  const response = await awaitWithSignal(ai.models.generateContent({
    model,
    contents,
    config: { responseMimeType: 'application/json', responseJsonSchema: AiDiagnosisJsonSchema },
  }), combined);
  const text = response.text;
  if (!text) throw new Error('Empty response from AI');
  return normalizeAiResponse(JSON.parse(text));
}

export async function runGeminiDiagnosis(
  input: DiagnoseInput,
  log: NormalizedLog | null,
  snapshot: ProjectSnapshot | null,
  deterministicFindings: DeterministicFinding[],
  files: GitHubFile[],
  signal?: AbortSignal
): Promise<GeminiAdapterResult> {
  const apiKey = process.env.GEMINI_API_KEY;

  if (!apiKey) {
    return deterministicFallback('not-configured', deterministicFindings, {}, { hasLog: !!log, filesInspected: files.length });
  }

  const ai = createClient(apiKey);
  const models = getGeminiModels();
  const decision = routeModel({ log, snapshot, findings: deterministicFindings });
  const prompt = buildPrompt(input, log, snapshot, deterministicFindings, files);
  const meta: AiMeta = { tier: decision.tier, model: decision.model, reason: decision.reason, cached: false, fellBack: false };

  // Identical prompt + model => identical answer. Skip the model entirely.
  const cache = getCache<CachedSynthesis>('ai-synthesis');
  const cacheKey = hashPrompt(decision.model, prompt);
  const hit = await cache.get(cacheKey);
  if (hit) {
    return {
      report: hit.report, usedAI: true, state: 'used', repairAttempted: false, parsingFailed: false,
      evidenceValidationRemoved: hit.evidenceValidationRemoved, meta: { ...hit.meta, cached: true },
    };
  }

  let rawResponse: unknown;
  let repairAttempted = false;
  let parsingFailed = false;

  // First attempt on the routed tier. A failed reasoning call degrades to the fast tier instead of failing the request.
  const attempts: Array<{ model: string; timeoutMs: number }> = [{
    model: decision.model,
    timeoutMs: decision.tier === 'reasoning' ? LIMITS.AI_REASONING_TIMEOUT_MS : LIMITS.AI_TIMEOUT_MS,
  }];
  if (decision.tier === 'reasoning') attempts.push({ model: models.fast, timeoutMs: LIMITS.AI_TIMEOUT_MS });

  let lastError: unknown;
  for (const [index, attempt] of attempts.entries()) {
    try {
      rawResponse = await generateJson(ai, attempt.model, prompt, attempt.timeoutMs, signal);
      meta.model = attempt.model;
      meta.fellBack = index > 0;
      lastError = undefined;
      break;
    } catch (err) {
      lastError = err;
      if (signal?.aborted) break; // The caller cancelled; do not spend another call.
    }
  }
  if (lastError !== undefined) {
    if ((lastError as Error).name === 'AbortError') {
      return deterministicFallback('timeout', deterministicFindings, { meta });
    }
    parsingFailed = lastError instanceof SyntaxError;
    return deterministicFallback(parsingFailed ? 'invalid-structured-output' : 'provider-error', deterministicFindings, { parsingFailed, httpStatus: getHttpStatus(lastError), meta });
  }

  // Validate with Zod
  let parsed = AiDiagnosisSchema.safeParse(rawResponse);
  if (!parsed.success) logSchemaIssues(parsed.error, 'initial');

  if (!parsed.success) {
    // One repair attempt. Structure repair is mechanical validation, so it always runs on the fast model.
    repairAttempted = true;
    try {
      const repairPrompt = `Correct this JSON object to match the provided AI diagnosis schema. Return only the corrected object.

Schema issues: ${JSON.stringify(safeIssueDetails(parsed.error))}

Original JSON (truncated):
${JSON.stringify(rawResponse).slice(0, 2000)}

Return only valid JSON.`;

      rawResponse = await generateJson(ai, models.fast, repairPrompt, LIMITS.AI_TIMEOUT_MS, signal);
      parsed = AiDiagnosisSchema.safeParse(rawResponse);
      if (!parsed.success) logSchemaIssues(parsed.error, 'repair');
    } catch {
      // Repair failed — fall through to deterministic fallback
    }
  }

  if (!parsed.success) return deterministicFallback('invalid-structured-output', deterministicFindings, { repairAttempted, parsingFailed, meta });

  // Post-process: apply the patch policy (rules own patches; AI patches only when no repository)
  const validated = { ...parsed.data, ...resolvePatches(parsed.data, files, deterministicFindings) };

  // Map to DiagnosisReport, adding IDs and usedAI
  let report: z.infer<typeof DiagnosisReport>;
  try {
    report = DiagnosisReport.parse({
      status: deterministicFindings.length ? 'diagnosed' : 'partial',
      ...validated,
      evidence: deterministicFindings.flatMap(finding => finding.evidence).slice(0, LIMITS.EVIDENCE_MAX),
      usedAI: true,
      severityCounts: computeSeverityCounts(validated),
    });
  } catch {
    return deterministicFallback('invalid-structured-output', deterministicFindings, { repairAttempted, parsingFailed: true, meta });
  }

  await cache.set(cacheKey, { report, meta: { ...meta }, evidenceValidationRemoved: validated.removed });
  return { report, usedAI: true, state: 'used', repairAttempted, parsingFailed: false, evidenceValidationRemoved: validated.removed, meta };
}

function deterministicFallback(
  state: Exclude<AiSynthesisState, 'used'>,
  findings: DeterministicFinding[],
  details: Partial<GeminiAdapterResult> = {},
  context?: ReportContext
): GeminiAdapterResult {
  return {
    report: buildDeterministicReport(findings, state, context), usedAI: false, state, repairAttempted: false,
    parsingFailed: false, evidenceValidationRemoved: false, ...details,
  };
}

function getHttpStatus(error: unknown): number | undefined {
  const value = error as { status?: unknown; response?: { status?: unknown } };
  const status = value.status ?? value.response?.status;
  return typeof status === 'number' ? status : undefined;
}

function safeIssueDetails(error: z.ZodError): Array<Record<string, unknown>> {
  return error.issues.slice(0, 8).map(issue => ({
    path: issue.path.map(String).join('.'), code: issue.code,
    expected: 'expected' in issue ? issue.expected : undefined,
    received: 'received' in issue ? issue.received : undefined,
  }));
}

function logSchemaIssues(error: z.ZodError, phase: 'initial' | 'repair'): void {
  if (process.env.BUILD_DOCTOR_DEBUG === 'true') {
    for (const issue of safeIssueDetails(error)) {
      console.warn('[BuildDoctor] AI schema validation failure', { failureCategory: 'invalid-structured-output', phase, ...issue });
    }
  }
}

function awaitWithSignal<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new DOMException('Aborted', 'AbortError'));
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true })),
  ]);
}

function computeSeverityCounts(report: z.infer<typeof AiDiagnosisSchema>) {
  const counts = { critical: 0, high: 0, medium: 0, low: 0 };
  counts[report.primaryDiagnosis.severity]++;
  for (const factor of report.contributingFactors ?? []) {
    counts[factor.severity]++;
  }
  return counts;
}

// ── Deterministic fallback report ─────────────────────────────────────────────

/** What the run actually looked at, so an empty result can be told apart: nothing wrong versus nothing understood. */
export interface ReportContext {
  hasLog: boolean;
  filesInspected: number;
}

export function buildDeterministicReport(
  findings: DeterministicFinding[],
  aiState: Exclude<AiSynthesisState, 'used'> = 'not-configured',
  context: ReportContext = { hasLog: true, filesInspected: 0 }
): z.infer<typeof DiagnosisReport> {
  const aiMessage = aiState === 'pending'
    ? 'AI synthesis is still running — this is the deterministic report.'
    : aiState === 'skipped'
    ? 'AI synthesis was skipped for this request, so this report uses deterministic analysis.'
    : aiState === 'budget-exhausted'
    ? "AI synthesis is paused because this server's AI budget is used up. The deterministic findings are shown."
    : aiState === 'not-configured'
    ? 'AI analysis was not performed — provide a GEMINI_API_KEY for full diagnosis.'
    : aiState === 'invalid-structured-output'
      ? 'The AI response could not be validated, so deterministic findings were returned.'
      : aiState === 'evidence-validation-failed'
        ? 'AI synthesis was unavailable because its evidence references could not be validated, so deterministic findings were returned.'
        : 'AI synthesis was unavailable, so this report uses deterministic analysis.';
  const primary = findings[0];

  // A repository was read, no log was given, and no rule fired: the configuration looks fine.
  if (!primary && !context.hasLog && context.filesInspected > 0) {
    return {
      status: 'no-issues',
      primaryDiagnosis: {
        title: 'No problems found',
        category: 'UNKNOWN',
        severity: 'low',
        confidence: 'medium',
        summary: `BuildDoctor checked ${context.filesInspected} ${context.filesInspected === 1 ? 'file' : 'files'} against its rules and none of them fired.`,
        whyItFails: 'Nothing in the repository configuration explains a build failure.',
      },
      evidence: [],
      contributingFactors: [],
      repairPlan: [],
      suggestedPatches: [],
      verificationCommands: [],
      unresolvedQuestions: ['Paste the failing build log to look for a cause that configuration alone cannot show.'],
      limitations: [
        'Static checks of configuration files only. This does not prove the build passes.',
        ...(aiState === 'not-configured' ? [] : [aiMessage]),
      ],
      usedAI: false,
    };
  }

  if (!primary) {
    return {
      status: 'insufficient-evidence',
      primaryDiagnosis: {
        title: 'Insufficient evidence to diagnose',
        category: 'UNKNOWN',
        severity: 'low',
        confidence: 'low',
        summary: 'No specific build failure patterns were detected in the provided log or repository files.',
        whyItFails: 'Insufficient information available to determine the root cause.',
      },
      evidence: [],
      contributingFactors: [],
      repairPlan: [
        {
          order: 1,
          title: 'Provide more build log context',
          description: 'Share the complete build log including the initial error messages.',
          risk: 'low',
          expectedOutcome: 'BuildDoctor will have enough context to identify the root cause.',
        },
      ],
      suggestedPatches: [],
      verificationCommands: [],
      unresolvedQuestions: [
        'What is the complete error message?',
        'What platform is being used for deployment?',
        'What does the build log show before the failure?',
      ],
      limitations: [
        ...(aiState === 'not-configured' ? [] : [aiMessage]),
        'Limited evidence available for diagnosis',
      ],
      usedAI: false,
    };
  }

  const deterministic: z.infer<typeof DiagnosisReport> = {
    status: findings.length > 0 ? 'partial' : 'insufficient-evidence',
    primaryDiagnosis: {
      title: primary.title,
      category: primary.category,
      severity: primary.severity,
      confidence: primary.confidence,
      summary: primary.summary,
      whyItFails: primary.recommendedAction,
    },
    evidence: findings.flatMap(f => f.evidence).slice(0, LIMITS.EVIDENCE_MAX),
    contributingFactors: findings.slice(1).map(f => ({
      title: f.title,
      description: f.summary,
      severity: f.severity,
    })),
    // One step per finding, most severe first. Rule-provided commands and files are copied verbatim.
    repairPlan: findings.slice(0, 8).map((finding, index) => ({
      order: index + 1,
      title: finding.title.slice(0, 200),
      description: finding.recommendedAction,
      risk: 'low' as const,
      ...(finding.patches?.length ? { files: [...new Set(finding.patches.map(p => p.file))] } : {}),
      ...((finding.commands?.length || finding.checkCommands?.length) ? { commands: [...(finding.commands ?? []), ...(finding.checkCommands ?? [])] } : {}),
      expectedOutcome: index === 0 ? 'The primary identified issue will be resolved.' : 'This contributing issue will be resolved.',
    })),
    suggestedPatches: toSuggestedPatches(findings),
    verificationCommands: [
      {
        command: 'npm run build',
        description: 'Rebuild after fixes',
        expectedOutcome: 'Build succeeds without errors',
      },
    ],
    // With no key set, AI is off by choice: say nothing about it. Other states add their own explanation below.
    unresolvedQuestions: [],
    limitations: [],
    usedAI: false,
    severityCounts: {
      critical: findings.filter(f => f.severity === 'critical').length,
      high: findings.filter(f => f.severity === 'high').length,
      medium: findings.filter(f => f.severity === 'medium').length,
      low: findings.filter(f => f.severity === 'low').length,
    },
  };
  return aiState === 'not-configured'
    ? deterministic
    : { ...deterministic, unresolvedQuestions: [aiMessage], limitations: [aiMessage] };
}
