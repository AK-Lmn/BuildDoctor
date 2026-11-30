import { describe, expect, it, vi } from 'vitest';
import { runCiDiagnosis, trimLog } from '@/action/src/run.mjs';
import { commentMarker } from '@/action/src/comment.mjs';
import { buildDeterministicReport } from '@/lib/gemini';
import { runDeterministicDiagnostics } from '@/lib/diagnostics';
import { normalizeBuildLog } from '@/lib/log-normalizer';
import type { DiagnoseResponse } from '@/lib/types';

const TOKEN = 'ghs_testtoken';

interface Call { method: string; url: string; body?: unknown; auth?: string }

function fakeGitHub(opts: {
  comments?: Array<{ id: number; body: string; user: { type: string } }>;
  jobs?: Array<{ id: number; name: string; conclusion: string }>;
  logs?: Record<number, string>;
} = {}) {
  const calls: Call[] = [];
  const fetchImpl = vi.fn(async (url: string | URL, init: RequestInit = {}) => {
    const u = String(url);
    const call: Call = { method: init.method ?? 'GET', url: u, auth: (init.headers as Record<string, string> | undefined)?.Authorization };
    if (init.body) call.body = JSON.parse(String(init.body));
    calls.push(call);
    const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
    if (/\/actions\/runs\/\d+\/jobs/.test(u)) return json({ jobs: opts.jobs ?? [{ id: 11, name: 'build', conclusion: 'failure' }, { id: 12, name: 'lint', conclusion: 'success' }] });
    const log = /\/actions\/jobs\/(\d+)\/logs/.exec(u);
    if (log) return new Response(opts.logs?.[Number(log[1])] ?? "2026-01-01T00:00:00.0000000Z npm ERR! code ERESOLVE\n2026-01-01T00:00:01.0000000Z Error: Process completed with exit code 1.", { status: 200 });
    if (/\/issues\/\d+\/comments/.test(u) && call.method === 'GET') return json(opts.comments ?? []);
    if (/\/issues\/\d+\/comments/.test(u) && call.method === 'POST') return json({ id: 99, html_url: 'https://github.com/o/r/pull/7#issuecomment-99' }, 201);
    if (/\/issues\/comments\/\d+/.test(u) && call.method === 'PATCH') return json({ id: 5, html_url: 'https://github.com/o/r/pull/7#issuecomment-5' });
    return json({ message: 'unexpected ' + u }, 404);
  });
  return { calls, fetchImpl: fetchImpl as unknown as typeof fetch };
}

/** Diagnose with the real engine so the comment is built from real findings. */
const diagnose = vi.fn(async (input: { buildLog?: string }): Promise<DiagnoseResponse> => {
  const findings = runDeterministicDiagnostics(normalizeBuildLog(input.buildLog ?? ''), [], {});
  return { deterministicFindings: findings, report: buildDeterministicReport(findings), filesInspected: [], aiUsed: false, aiSynthesisState: 'not-configured', processingMs: 1 };
});

const event = (over: Record<string, unknown> = {}) => ({
  workflow_run: { id: 42, name: 'CI', html_url: 'https://github.com/o/r/actions/runs/42', head_sha: 'a'.repeat(40), conclusion: 'failure', pull_requests: [{ number: 7 }] },
  repository: { full_name: 'o/r', private: false },
  ...over,
});

const base = { token: TOKEN, apiBase: 'https://api.github.com', log: () => {} };

describe('runCiDiagnosis', () => {
  it('diagnoses only the failed jobs and posts one comment on the pull request', async () => {
    const gh = fakeGitHub();
    const result = await runCiDiagnosis({ ...base, event: event(), fetchImpl: gh.fetchImpl, diagnose });
    expect(result).toMatchObject({ status: 'posted', commentId: 99 });

    expect(gh.calls.some(c => /jobs\/12\/logs/.test(c.url))).toBe(false); // the passing job is never fetched
    const post = gh.calls.find(c => c.method === 'POST')!;
    expect(post.url).toBe('https://api.github.com/repos/o/r/issues/7/comments');
    expect(post.auth).toBe(`Bearer ${TOKEN}`);
    const body = (post.body as { body: string }).body;
    expect(body.startsWith(commentMarker('CI'))).toBe(true);
    expect(body).toContain('Peer dependency conflict');
  });

  it('sends the failed log, the commit and the repository to the diagnose endpoint', async () => {
    diagnose.mockClear();
    await runCiDiagnosis({ ...base, event: event(), fetchImpl: fakeGitHub().fetchImpl, diagnose });
    const input = diagnose.mock.calls[0][0] as { platform: string; repositoryUrl?: string; gitRef?: string; buildLog: string };
    expect(input).toMatchObject({ platform: 'github-actions', repositoryUrl: 'https://github.com/o/r', gitRef: 'a'.repeat(40) });
    expect(input.buildLog).toContain('ERESOLVE');
  });

  it('never sends a private repository URL to the diagnose endpoint (log-only)', async () => {
    diagnose.mockClear();
    await runCiDiagnosis({ ...base, event: event({ repository: { full_name: 'o/r', private: true } }), fetchImpl: fakeGitHub().fetchImpl, diagnose });
    expect((diagnose.mock.calls[0][0] as { repositoryUrl?: string }).repositoryUrl).toBeUndefined();
  });

  it('updates the existing BuildDoctor comment instead of adding a new one', async () => {
    const gh = fakeGitHub({ comments: [
      { id: 3, body: 'unrelated', user: { type: 'User' } },
      { id: 5, body: `${commentMarker('CI')}\nold`, user: { type: 'Bot' } },
    ] });
    const result = await runCiDiagnosis({ ...base, event: event(), fetchImpl: gh.fetchImpl, diagnose });
    expect(result).toMatchObject({ status: 'updated', commentId: 5 });
    expect(gh.calls.some(c => c.method === 'POST')).toBe(false);
    expect(gh.calls.find(c => c.method === 'PATCH')!.url).toBe('https://api.github.com/repos/o/r/issues/comments/5');
  });

  it('ignores a marker pasted by a human, so a user cannot hijack the update path', async () => {
    const gh = fakeGitHub({ comments: [{ id: 3, body: `${commentMarker('CI')} fake`, user: { type: 'User' } }] });
    const result = await runCiDiagnosis({ ...base, event: event(), fetchImpl: gh.fetchImpl, diagnose });
    expect(result.status).toBe('posted');
  });

  it('skips quietly when the run has no pull request', async () => {
    const gh = fakeGitHub();
    const result = await runCiDiagnosis({ ...base, event: event({ workflow_run: { ...event().workflow_run, pull_requests: [] } }), fetchImpl: gh.fetchImpl, diagnose });
    expect(result).toMatchObject({ status: 'skipped', reason: expect.stringMatching(/pull request/i) });
    expect(gh.calls).toHaveLength(0);
  });

  it('skips when the run did not fail', async () => {
    const gh = fakeGitHub();
    const result = await runCiDiagnosis({ ...base, event: event({ workflow_run: { ...event().workflow_run, conclusion: 'success' } }), fetchImpl: gh.fetchImpl, diagnose });
    expect(result.status).toBe('skipped');
  });

  it('does not fail the workflow when diagnosis breaks: reports an error result instead of throwing', async () => {
    const result = await runCiDiagnosis({ ...base, event: event(), fetchImpl: fakeGitHub().fetchImpl, diagnose: async () => { throw new Error('api down'); } });
    expect(result).toMatchObject({ status: 'error', reason: 'api down' });
  });

  it('keeps the end of a huge log, where the failure is', () => {
    const log = 'start\n' + 'noise\n'.repeat(50_000) + 'FINAL ERROR';
    const trimmed = trimLog(log, 1000);
    expect(trimmed.length).toBeLessThanOrEqual(1100);
    expect(trimmed.endsWith('FINAL ERROR')).toBe(true);
    expect(trimLog('short', 1000)).toBe('short');
  });
});
