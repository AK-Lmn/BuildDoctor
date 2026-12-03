import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ generateContent: vi.fn() }));
vi.mock('@google/genai', () => ({ GoogleGenAI: class { models = { generateContent: mocks.generateContent }; } }));

import { runDiagnosis } from '@/lib/pipeline';
import type { DiagnoseEvent, DiagnoseInput } from '@/lib/types';

const PKG = JSON.stringify({ name: 'app', scripts: { dev: 'next dev' }, dependencies: { next: '^15.0.0' } }, null, 2) + '\n';
const FILES: Record<string, string> = { 'package.json': PKG, 'next.config.ts': 'export default {};\n' };

const github = { calls: 0, delayMs: 0 };

function stubGitHub() {
  vi.stubGlobal('fetch', vi.fn(async (url: string | URL) => {
    github.calls++;
    if (github.delayMs) await new Promise(r => setTimeout(r, github.delayMs));
    const u = String(url);
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'x-ratelimit-remaining': '59', 'x-ratelimit-limit': '60' } });
    if (/\/repos\/o\/r$/.test(u)) return json({ full_name: 'o/r', default_branch: 'main', private: false, description: null, size: 1, language: 'TypeScript' });
    if (u.includes('/git/trees/')) return json({ truncated: false, tree: Object.keys(FILES).map(path => ({ path, type: 'blob', size: FILES[path].length, sha: 'x', url: 'x' })) });
    const m = /\/contents\/([^?]+)/.exec(u);
    if (m && FILES[decodeURIComponent(m[1])] !== undefined) return json({ encoding: 'base64', size: 1, content: Buffer.from(FILES[m[1]]).toString('base64') });
    return new Response('{}', { status: 404 });
  }));
}

/**
 * Runs the pipeline on a fake clock. Stubbed network and model delays are advanced explicitly, so every
 * timing assertion below is exact and cannot flake on a slow machine.
 */
async function settle<T>(promise: Promise<T>): Promise<T> {
  const outcome = promise.then(value => ({ ok: true as const, value }), error => ({ ok: false as const, error }));
  let done = false;
  void outcome.then(() => { done = true; });
  while (!done) await vi.advanceTimersByTimeAsync(25);
  const result = await outcome;
  if (!result.ok) throw result.error;
  return result.value;
}

async function collect(input: DiagnoseInput, repo?: { owner: string; repo: string; ref?: string }) {
  const events: Array<DiagnoseEvent & { at: number; githubCallsAtEmit: number }> = [];
  const t0 = Date.now();
  const response = await settle(runDiagnosis({
    input,
    repo,
    signal: new AbortController().signal,
    emit: e => events.push({ ...e, at: Date.now() - t0, githubCallsAtEmit: github.calls }),
  }));
  return { events, response };
}

const LOG = "Module not found: Can't resolve '@/x'\nsrc/a.ts(1,1): error TS2339: nope";

describe('diagnosis pipeline events', () => {
  beforeEach(() => { vi.useFakeTimers(); github.calls = 0; github.delayMs = 0; delete process.env.GEMINI_API_KEY; stubGitHub(); });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); mocks.generateContent.mockReset(); delete process.env.GEMINI_API_KEY; });

  it('announces exactly the stages that will run', async () => {
    const { events } = await collect({ platform: 'vercel', buildLog: LOG });
    const plan = events.find(e => e.type === 'plan');
    expect(plan && plan.type === 'plan' && plan.stages).toEqual(['input', 'log', 'checks', 'synthesis']);

    const repo = await collect({ platform: 'vercel', repositoryUrl: 'https://github.com/o/r' }, { owner: 'o', repo: 'r' });
    const repoPlan = repo.events.find(e => e.type === 'plan');
    expect(repoPlan && repoPlan.type === 'plan' && repoPlan.stages).toEqual(['input', 'repository', 'tree', 'files', 'checks', 'synthesis']);
  });

  it('emits every stage as a start/done pair in plan order, ending with complete', async () => {
    const { events } = await collect({ platform: 'vercel', buildLog: LOG });
    const stageEvents = events.filter(e => e.type === 'stage').map(e => e.type === 'stage' ? `${e.stage}:${e.status}` : '');
    expect(stageEvents).toEqual(['input:start', 'input:done', 'log:start', 'log:done', 'checks:start', 'checks:done', 'synthesis:start', 'synthesis:done']);
    expect(events[events.length - 1].type).toBe('complete');
  });

  it('streams log findings right away, before any GitHub request is made', async () => {
    github.delayMs = 250;
    const { events } = await collect({ platform: 'vercel', buildLog: LOG, repositoryUrl: 'https://github.com/o/r' }, { owner: 'o', repo: 'r' });
    const logFindings = events.find(e => e.type === 'findings' && e.source === 'log')!;
    expect(logFindings.githubCallsAtEmit).toBe(0);
    expect(logFindings.at).toBe(0); // nothing was waited for
    const complete = events.find(e => e.type === 'complete')!;
    expect(complete.at).toBeGreaterThanOrEqual(750); // metadata, tree and files each took 250ms
    if (logFindings.type === 'findings') expect(logFindings.findings.length).toBeGreaterThan(0);
  });

  it('reports repository progress from the real fetch, not from timers', async () => {
    const { events } = await collect({ platform: 'vercel', repositoryUrl: 'https://github.com/o/r' }, { owner: 'o', repo: 'r' });
    const byStage = (stage: string, status: string) => events.find(e => e.type === 'stage' && e.stage === stage && e.status === status);
    // The tree is "done" only after the tree request returned: its done event must follow the repository done event.
    expect(byStage('repository', 'done')!.at).toBeLessThanOrEqual(byStage('tree', 'done')!.at);
    expect(byStage('tree', 'done')!.at).toBeLessThanOrEqual(byStage('files', 'done')!.at);
    const snapshotEvent = events.find(e => e.type === 'snapshot');
    expect(snapshotEvent).toBeDefined();
    const repoFindings = events.find(e => e.type === 'findings' && e.source === 'repo');
    expect(repoFindings && repoFindings.type === 'findings' && repoFindings.findings.map(f => f.ruleId)).toContain('missing-build-script');
  });

  it('reports the real GitHub rate limit once the metadata response arrives, and never for log-only runs', async () => {
    const repo = await collect({ platform: 'vercel', repositoryUrl: 'https://github.com/o/r' }, { owner: 'o', repo: 'r' });
    const github = repo.events.find(e => e.type === 'github');
    expect(github && github.type === 'github' && github.rateLimit).toMatchObject({ remaining: 59, limit: 60, authenticated: false });
    const repoDone = repo.events.find(e => e.type === 'stage' && e.stage === 'repository' && e.status === 'done')!;
    expect(github!.at).toBeGreaterThanOrEqual(repoDone.at - 5);

    const logOnly = await collect({ platform: 'vercel', buildLog: LOG });
    expect(logOnly.events.some(e => e.type === 'github')).toBe(false);
  });

  it('reports a clean repository as no problems, not as a failure to diagnose', async () => {
    const clean = JSON.stringify({ name: 'app', scripts: { build: 'next build' }, dependencies: { next: '^15' } }, null, 2) + '\n';
    FILES['package.json'] = clean;
    try {
      const { response } = await collect({ platform: 'vercel', repositoryUrl: 'https://github.com/o/r' }, { owner: 'o', repo: 'r' });
      expect(response.deterministicFindings).toEqual([]);
      expect(response.report.status).toBe('no-issues');
    } finally {
      FILES['package.json'] = PKG;
    }
  });

  it('does not call the model for a clean repository, and says AI was skipped rather than not configured', async () => {
    process.env.GEMINI_API_KEY = 'k';
    const clean = JSON.stringify({ name: 'app', scripts: { build: 'next build' }, dependencies: { next: '^15' } }, null, 2) + '\n';
    FILES['package.json'] = clean;
    try {
      const { response } = await collect({ platform: 'vercel', repositoryUrl: 'https://github.com/o/r' }, { owner: 'o', repo: 'r' });
      expect(response.report.status).toBe('no-issues');
      expect(response.aiSynthesisState).toBe('skipped');
      expect(mocks.generateContent).not.toHaveBeenCalled();
    } finally {
      FILES['package.json'] = PKG;
    }
  });

  it('counts the rules it actually ran, so the report can show real numbers', async () => {
    const logOnly = await collect({ platform: 'vercel', buildLog: LOG });
    expect(logOnly.response.rulesRun).toBeGreaterThan(0);
    const repo = await collect({ platform: 'vercel', repositoryUrl: 'https://github.com/o/r' }, { owner: 'o', repo: 'r' });
    // A repository run evaluates the repo rules too, so it runs strictly more rules than an empty-log run would skip.
    expect(repo.response.rulesRun).toBeGreaterThanOrEqual(6);
  });

  it('emits the deterministic report while AI synthesis is still running, then the enriched one', async () => {
    process.env.GEMINI_API_KEY = 'k';
    mocks.generateContent.mockImplementation(async () => {
      await new Promise(r => setTimeout(r, 300));
      return { text: JSON.stringify({ primaryDiagnosis: { title: 'AI title', category: 'MODULE_NOT_FOUND', severity: 'critical', confidence: 'high', summary: 's', whyItFails: 'w' } }) };
    });
    const { events, response } = await collect({ platform: 'vercel', buildLog: LOG });
    const preliminary = events.find(e => e.type === 'preliminary')!;
    const complete = events.find(e => e.type === 'complete')!;
    expect(preliminary.type === 'preliminary' && preliminary.response.aiSynthesisState).toBe('pending');
    expect(preliminary.type === 'preliminary' && preliminary.response.deterministicFindings.length).toBeGreaterThan(0);
    expect(preliminary.at).toBe(0);
    expect(complete.at - preliminary.at).toBeGreaterThanOrEqual(300); // the model took 300ms and the report did not wait for it
    expect(response.aiUsed).toBe(true);
    expect(response.report.primaryDiagnosis.title).toBe('AI title');
  });

  it('still completes with a deterministic report when AI is not configured', async () => {
    const { events, response } = await collect({ platform: 'vercel', buildLog: LOG });
    expect(response.aiSynthesisState).toBe('not-configured');
    const synthesisDone = events.find(e => e.type === 'stage' && e.stage === 'synthesis' && e.status === 'done');
    expect(synthesisDone && synthesisDone.type === 'stage' && synthesisDone.detail).toMatch(/not configured/i);
  });

  it('surfaces repository failures as a typed pipeline error', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 404 })));
    await expect(collect({ platform: 'vercel', repositoryUrl: 'https://github.com/o/r' }, { owner: 'o', repo: 'r' })).rejects.toMatchObject({ code: 'REPOSITORY_NOT_FOUND', status: 404 });
  });
});
