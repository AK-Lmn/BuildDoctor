/** Runs the diagnosis pipeline in-process, for callers that live inside this app (the webhook). */

import { LIMITS } from './config';
import { parseGitHubUrl } from './github/url-parser';
import { runDiagnosis } from './pipeline';
import { aiPolicyFor } from './policy';
import type { DiagnoseInput, DiagnoseResponse } from './types';

/** The webhook is a trusted, signed caller. It still spends from the shared model budget and honors `allowAi`. */
export async function diagnoseInProcess(input: DiagnoseInput): Promise<DiagnoseResponse> {
  const parsed = input.repositoryUrl ? parseGitHubUrl(input.repositoryUrl) : undefined;
  return runDiagnosis({
    input,
    repo: parsed ? { owner: parsed.owner, repo: parsed.repo, ref: parsed.ref } : undefined,
    emit: () => {},
    signal: AbortSignal.timeout(LIMITS.TOTAL_REQUEST_TIMEOUT_MS),
    ai: process.env.GEMINI_API_KEY ? aiPolicyFor({ id: 'webhook', tier: 'token' }, input.allowAi) : { allowed: true },
  });
}
