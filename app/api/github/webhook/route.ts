/**
 * POST /api/github/webhook — GitHub App bot.
 *
 * Subscribes to `workflow_run`. When a run fails on a pull request it diagnoses the failed jobs
 * and posts (or updates) one comment with copy-paste fix commands.
 *
 * Configuration (all required to enable the bot):
 *   GITHUB_WEBHOOK_SECRET    the App's webhook secret
 *   GITHUB_APP_ID            the App's numeric id
 *   GITHUB_APP_PRIVATE_KEY   the App's PEM private key (literal "\n" sequences are accepted)
 *
 * App permissions: Actions (read), Pull requests (write). Event: Workflow run.
 */

import { NextRequest, NextResponse, after } from 'next/server';
import { getInstallationToken, verifyWebhookSignature } from '@/lib/github/app';
import { diagnoseInProcess } from '@/lib/ci-diagnose';
import { runCiDiagnosis } from '@/action/src/run.mjs';
import type { DiagnoseInput } from '@/lib/types';

export const runtime = 'nodejs';
export const maxDuration = 60;

const FAILED = new Set(['failure', 'timed_out']);
/** Overridable for GitHub Enterprise Server and for local testing against a fake API. */
const githubApi = () => process.env.GITHUB_API_URL || 'https://api.github.com';

const json = (body: unknown, status: number) => NextResponse.json(body, { status });

export async function POST(request: NextRequest): Promise<Response> {
  const secret = process.env.GITHUB_WEBHOOK_SECRET;
  const appId = process.env.GITHUB_APP_ID;
  const privateKey = process.env.GITHUB_APP_PRIVATE_KEY;
  if (!secret || !appId || !privateKey) {
    return json({ error: { code: 'NOT_CONFIGURED', message: 'The GitHub App is not configured on this server.' } }, 503);
  }

  // The signature covers the exact bytes GitHub sent, so read the raw body once.
  const rawBody = await request.text();
  if (!verifyWebhookSignature(rawBody, request.headers.get('x-hub-signature-256'), secret)) {
    return json({ error: { code: 'INVALID_SIGNATURE', message: 'Signature check failed.' } }, 401);
  }

  const eventName = request.headers.get('x-github-event');
  if (eventName === 'ping') return json({ ok: true }, 200);
  if (eventName !== 'workflow_run') return json({ ignored: `event ${eventName}` }, 202);

  let payload: {
    action?: string;
    installation?: { id?: number };
    workflow_run?: { conclusion?: string; event?: string; pull_requests?: unknown[] };
  };
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return json({ error: { code: 'INVALID_INPUT', message: 'Body must be JSON.' } }, 400);
  }

  const run = payload.workflow_run;
  // Runs from forks arrive with an empty pull_requests list, so a pull_request-triggered run is enough here.
  const forPullRequest = !!run?.pull_requests?.length || run?.event === 'pull_request';
  if (payload.action !== 'completed' || !FAILED.has(run?.conclusion ?? '') || !forPullRequest) {
    return json({ ignored: 'not a failed pull request run' }, 202);
  }
  const installationId = payload.installation?.id;
  if (!Number.isInteger(installationId)) {
    return json({ error: { code: 'INVALID_INPUT', message: 'Missing installation id.' } }, 400);
  }

  const task = async () => {
    try {
      const token = await getInstallationToken(installationId as number, appId, privateKey, fetch, githubApi());
      const result = await runCiDiagnosis({ event: payload, token, apiBase: githubApi(), allowAiForPrivate: process.env.BUILDDOCTOR_AI_PRIVATE_LOGS === 'true', diagnose: input => diagnoseInProcess(input as DiagnoseInput) });
      if (result.status === 'error') console.warn('[BuildDoctor] webhook diagnosis failed:', result.reason);
    } catch (err) {
      console.warn('[BuildDoctor] webhook error:', (err as Error).message);
    }
  };

  // GitHub gives deliveries ~10s. Answer now and finish the work after the response.
  // Outside a request scope (tests, scripts) `after` throws, so the work simply runs inline.
  try {
    after(task);
  } catch {
    await task();
  }
  return json({ accepted: true }, 202);
}
