import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ generateContent: vi.fn() }));
vi.mock('@google/genai', () => ({ GoogleGenAI: class { models = { generateContent: mocks.generateContent }; } }));

import { NextRequest } from 'next/server';
import { POST } from '@/app/api/diagnose/route';
import { resetPolicyState } from '@/lib/policy';

const LOG = "Module not found: Can't resolve '@/x'";
const aiResponse = { primaryDiagnosis: { title: 'AI', category: 'MODULE_NOT_FOUND', severity: 'critical', confidence: 'high', summary: 's', whyItFails: 'w' } };

function post(body: unknown, headers: Record<string, string> = {}) {
  return POST(new NextRequest('http://localhost/api/diagnose', {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.50', ...headers },
  }));
}

describe('POST /api/diagnose protection', () => {
  beforeEach(() => {
    resetPolicyState();
    for (const k of ['BUILDDOCTOR_API_TOKENS', 'BUILDDOCTOR_AI_DAILY_CAP']) delete process.env[k];
    process.env.GEMINI_API_KEY = 'k';
    mocks.generateContent.mockResolvedValue({ text: JSON.stringify(aiResponse) });
  });
  afterEach(() => { delete process.env.GEMINI_API_KEY; delete process.env.BUILDDOCTOR_API_TOKENS; mocks.generateContent.mockReset(); });

  it('answers 429 with Retry-After once an anonymous client exceeds its request budget', async () => {
    for (let i = 0; i < 15; i++) expect((await post({ platform: 'vercel', buildLog: `${LOG} ${i}` })).status).toBe(200);
    const res = await post({ platform: 'vercel', buildLog: LOG });
    expect(res.status).toBe(429);
    expect(Number(res.headers.get('retry-after'))).toBeGreaterThan(0);
    expect((await res.json()).error.code).toBe('RATE_LIMITED');
  });

  it('does the same for the streaming transport, before any stream starts', async () => {
    for (let i = 0; i < 15; i++) await post({ platform: 'vercel', buildLog: `${LOG} ${i}` });
    const res = await post({ platform: 'vercel', buildLog: LOG }, { accept: 'text/event-stream' });
    expect(res.status).toBe(429);
    expect(res.headers.get('content-type')).toContain('application/json');
  });

  it('serves a token holder well past the anonymous limit', async () => {
    process.env.BUILDDOCTOR_API_TOKENS = 'tok_aaaaaaaaaaaaaaaaaaaa';
    for (let i = 0; i < 25; i++) {
      const res = await post({ platform: 'vercel', buildLog: `${LOG} ${i}`, allowAi: false }, { authorization: 'Bearer tok_aaaaaaaaaaaaaaaaaaaa' });
      expect(res.status).toBe(200);
    }
  });

  it('rejects a wrong token with 401', async () => {
    process.env.BUILDDOCTOR_API_TOKENS = 'tok_aaaaaaaaaaaaaaaaaaaa';
    const res = await post({ platform: 'vercel', buildLog: LOG }, { authorization: 'Bearer nope-nope-nope-nope' });
    expect(res.status).toBe(401);
  });

  it('returns the deterministic report without calling the model once the AI budget is spent', async () => {
    for (let i = 0; i < 8; i++) await post({ platform: 'vercel', buildLog: `${LOG} unique-${i}` });
    expect(mocks.generateContent).toHaveBeenCalledTimes(8);
    const res = await post({ platform: 'vercel', buildLog: `${LOG} one-too-many` });
    const data = await res.json();
    expect(res.status).toBe(200);
    expect(data.aiSynthesisState).toBe('budget-exhausted');
    expect(data.deterministicFindings.length).toBeGreaterThan(0);
    expect(mocks.generateContent).toHaveBeenCalledTimes(8);
    expect(data.report.limitations.join(' ')).toMatch(/budget/i);
  });

  it('honors allowAi: false by never sending the log to the model', async () => {
    const res = await post({ platform: 'vercel', buildLog: LOG, allowAi: false });
    const data = await res.json();
    expect(data.aiSynthesisState).toBe('skipped');
    expect(data.aiUsed).toBe(false);
    expect(mocks.generateContent).not.toHaveBeenCalled();
    expect(data.report.limitations.join(' ')).toMatch(/skipped/i);
  });
});
