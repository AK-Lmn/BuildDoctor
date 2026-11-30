import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { POST } from '@/app/api/diagnose/route';

/**
 * Drives the real route handler with GitHub's REST API stubbed at the network boundary.
 * Everything between the request and the response is production code.
 */

const PKG = JSON.stringify({ name: 'app', scripts: { dev: 'next dev' }, dependencies: { next: '^15.0.0' } }, null, 2) + '\n';
const REPO_FILES: Record<string, string> = { 'package.json': PKG, 'next.config.ts': 'export default {};\n' };

function stubGitHub(files: Record<string, string> = REPO_FILES) {
  vi.stubGlobal('fetch', vi.fn(async (url: string | URL) => {
    const u = String(url);
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'x-ratelimit-remaining': '59', 'x-ratelimit-limit': '60' } });
    if (/\/repos\/o\/r$/.test(u)) return json({ full_name: 'o/r', default_branch: 'main', private: false, description: null, size: 1, language: 'TypeScript' });
    if (u.includes('/git/trees/')) return json({ truncated: false, tree: Object.keys(files).map(path => ({ path, type: 'blob', size: files[path].length, sha: 'x', url: 'x' })) });
    const m = /\/contents\/([^?]+)/.exec(u);
    if (m && files[decodeURIComponent(m[1])] !== undefined) {
      return json({ encoding: 'base64', size: files[m[1]].length, content: Buffer.from(files[m[1]]).toString('base64') });
    }
    return new Response('{}', { status: 404 });
  }));
}

function post(body: unknown) {
  return POST(new NextRequest('http://localhost/api/diagnose', { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }));
}

async function readSse(res: Response) {
  const { parseSseBuffer } = await import('@/lib/sse');
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  const events: Array<{ type: string } & Record<string, unknown>> = [];
  let buffer = '';
  while (true) {
    const { value, done } = await reader.read();
    if (value) {
      const out = parseSseBuffer(buffer + decoder.decode(value, { stream: true }));
      buffer = out.rest;
      events.push(...(out.events as never[]));
    }
    if (done) break;
  }
  return events;
}

describe('POST /api/diagnose (SSE)', () => {
  beforeEach(() => { delete process.env.GEMINI_API_KEY; stubGitHub(); });
  afterEach(() => { vi.unstubAllGlobals(); });

  it('streams typed events over text/event-stream and ends with the same result the JSON transport returns', async () => {
    const body = { repositoryUrl: 'https://github.com/o/r', platform: 'vercel', buildLog: "Module not found: Can't resolve '@/x'" };
    const res = await POST(new NextRequest('http://localhost/api/diagnose', { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', accept: 'text/event-stream' } }));
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    expect(res.headers.get('cache-control')).toContain('no-cache');

    const events = await readSse(res);
    const types = events.map(e => e.type);
    expect(types[0]).toBe('plan');
    expect(types[types.length - 1]).toBe('complete');
    expect(types.indexOf('findings')).toBeLessThan(types.indexOf('snapshot')); // log findings precede repo work
    expect(types).not.toContain('error');

    const complete = events[events.length - 1] as unknown as { response: { deterministicFindings: Array<{ ruleId: string }>; processingMs: number } };
    const json = await (await post(body)).json();
    expect(complete.response.deterministicFindings.map(f => f.ruleId)).toEqual(json.deterministicFindings.map((f: { ruleId: string }) => f.ruleId));
  });

  it('reports a repository failure as an in-stream error event', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 404 })));
    const res = await POST(new NextRequest('http://localhost/api/diagnose', { method: 'POST', body: JSON.stringify({ repositoryUrl: 'https://github.com/o/r', platform: 'vercel' }), headers: { 'content-type': 'application/json', accept: 'text/event-stream' } }));
    expect(res.status).toBe(200);
    const events = await readSse(res);
    const error = events.find(e => e.type === 'error') as unknown as { error: { code: string } };
    expect(error.error.code).toBe('REPOSITORY_NOT_FOUND');
    expect(events.some(e => e.type === 'complete')).toBe(false);
  });

  it('still rejects invalid input with a plain JSON 400 before any stream starts', async () => {
    const res = await POST(new NextRequest('http://localhost/api/diagnose', { method: 'POST', body: JSON.stringify({ platform: 'vercel' }), headers: { 'content-type': 'application/json', accept: 'text/event-stream' } }));
    expect(res.status).toBe(400);
    expect((await res.json()).error.code).toBe('INVALID_INPUT');
  });
});

describe('POST /api/diagnose (JSON) — repository path', () => {
  beforeEach(() => { delete process.env.GEMINI_API_KEY; stubGitHub(); });
  afterEach(() => { vi.unstubAllGlobals(); });

  it('returns rule-generated diffs and commands for a repository with a missing build script', async () => {
    const res = await post({ repositoryUrl: 'https://github.com/o/r', platform: 'vercel' });
    expect(res.status).toBe(200);
    const data = await res.json();

    const finding = data.deterministicFindings.find((f: { ruleId: string }) => f.ruleId === 'missing-build-script');
    expect(finding.patches[0].diff).toContain('+    "build": "next build"');
    expect(data.report.suggestedPatches[0]).toMatchObject({ source: 'rule', file: 'package.json' });
    expect(data.report.repairPlan[0].commands).toEqual(['npm run build']);
    expect(data.aiSynthesisState).toBe('not-configured');
  });
});
