/**
 * POST /api/diagnose — BuildDoctor diagnostic endpoint.
 * Node.js runtime only. Never runs repository code.
 *
 * Two transports over one pipeline (lib/pipeline.ts):
 *   Accept: text/event-stream  -> Server-Sent Events, one event per real pipeline step
 *   anything else              -> a single JSON response (CLI, GitHub Action, scripts)
 */

import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { DiagnoseInput, type DiagnoseEvent, type DiagnoseResponse } from '@/lib/types';
import { LIMITS } from '@/lib/config';
import { parseGitHubUrl } from '@/lib/github/url-parser';
import { PipelineError, runDiagnosis } from '@/lib/pipeline';
import { aiPolicyFor, authorize, type AiPolicy } from '@/lib/policy';
import { formatSse } from '@/lib/sse';

export const runtime = 'nodejs';
export const maxDuration = 60; // Vercel Pro supports up to 60s

type RepoRef = { owner: string; repo: string; ref?: string };

// ── Input validation ──────────────────────────────────────────────────────────

const InputSchema = DiagnoseInput.extend({
  repositoryUrl: z.string().max(LIMITS.REPO_URL_MAX_CHARS).optional(),
  buildLog: z.string().max(LIMITS.BUILD_LOG_MAX_CHARS).optional(),
}).refine(
  d => !!(d.repositoryUrl || d.buildLog),
  { message: 'At least one of repositoryUrl or buildLog must be provided', path: ['repositoryUrl'] }
);

// ── Error helpers ─────────────────────────────────────────────────────────────

function errorResponse(code: string, message: string, status: number = 400, extra: Record<string, unknown> = {}, headers: Record<string, string> = {}) {
  return NextResponse.json({ error: { code, message }, ...extra }, { status, headers });
}

// ── Handler ───────────────────────────────────────────────────────────────────

export async function POST(request: NextRequest): Promise<Response> {
  // Identify and rate-limit the caller before doing any work, including reading the body.
  const access = authorize(request);
  if (!access.ok) {
    return errorResponse(access.code, access.message, access.status, {}, access.retryAfterSec ? { 'Retry-After': String(access.retryAfterSec) } : {});
  }

  // Everything that can be rejected up front is rejected with a plain JSON status code.
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return errorResponse('INVALID_INPUT', 'Request body must be valid JSON');
  }

  const parsedInput = InputSchema.safeParse(body);
  if (!parsedInput.success) {
    return errorResponse('INVALID_INPUT', parsedInput.error.issues[0]?.message ?? 'Invalid input');
  }
  const input = parsedInput.data;

  let repo: RepoRef | undefined;
  if (input.repositoryUrl) {
    try {
      const parsed = parseGitHubUrl(input.repositoryUrl);
      repo = { owner: parsed.owner, repo: parsed.repo, ref: parsed.ref };
    } catch (err) {
      const msg = (err as Error).message;
      return errorResponse(msg.includes('private') ? 'PRIVATE_REPOSITORY_UNSUPPORTED' : 'INVALID_GITHUB_URL', msg);
    }
  }

  // Model spend is budgeted separately. When it runs out the request still succeeds, without synthesis.
  const ai: AiPolicy = process.env.GEMINI_API_KEY ? aiPolicyFor(access.identity, input.allowAi) : { allowed: true };

  // One budget for the whole request; also aborts when the client disconnects.
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), LIMITS.TOTAL_REQUEST_TIMEOUT_MS);
  request.signal.addEventListener('abort', () => controller.abort(), { once: true });

  const wantsStream = (request.headers.get('accept') ?? '').includes('text/event-stream');
  return wantsStream
    ? streamResponse(input, repo, controller, timeout, ai)
    : jsonResponse(input, repo, controller, timeout, ai);
}

// ── JSON transport ────────────────────────────────────────────────────────────

async function jsonResponse(
  input: DiagnoseInput,
  repo: RepoRef | undefined,
  controller: AbortController,
  timeout: ReturnType<typeof setTimeout>,
  ai: AiPolicy
): Promise<Response> {
  try {
    const response: DiagnoseResponse = await runDiagnosis({ input, repo, emit: () => {}, signal: controller.signal, ai });
    return NextResponse.json(response);
  } catch (err) {
    if (err instanceof PipelineError) {
      return errorResponse(err.code, err.message, err.status, err.githubRateLimit ? { githubRateLimit: err.githubRateLimit } : {});
    }
    if ((err as Error).name === 'AbortError') return errorResponse('INTERNAL_ERROR', 'Request timed out', 504);
    // Never expose internal error details
    console.error('[BuildDoctor] Unhandled error:', (err as Error).message);
    return errorResponse('INTERNAL_ERROR', 'An unexpected error occurred', 500);
  } finally {
    clearTimeout(timeout);
  }
}

// ── SSE transport ─────────────────────────────────────────────────────────────

function streamResponse(
  input: DiagnoseInput,
  repo: RepoRef | undefined,
  controller: AbortController,
  timeout: ReturnType<typeof setTimeout>,
  ai: AiPolicy
): Response {
  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    async start(streamController) {
      let closed = false;
      const send = (event: DiagnoseEvent) => {
        if (closed) return;
        try {
          streamController.enqueue(encoder.encode(formatSse(event)));
        } catch {
          closed = true; // client went away
        }
      };

      try {
        await runDiagnosis({ input, repo, emit: send, signal: controller.signal, ai });
      } catch (err) {
        if (err instanceof PipelineError) {
          send({ type: 'error', error: { code: err.code as never, message: err.message }, githubRateLimit: err.githubRateLimit });
        } else if ((err as Error).name === 'AbortError') {
          send({ type: 'error', error: { code: 'INTERNAL_ERROR', message: 'Request timed out' } });
        } else {
          console.error('[BuildDoctor] Unhandled error:', (err as Error).message);
          send({ type: 'error', error: { code: 'INTERNAL_ERROR', message: 'An unexpected error occurred' } });
        }
      } finally {
        clearTimeout(timeout);
        if (!closed) {
          closed = true;
          try { streamController.close(); } catch { /* already closed */ }
        }
      }
    },
    cancel() {
      clearTimeout(timeout);
      controller.abort();
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    },
  });
}
