import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ generateContent: vi.fn() }));
vi.mock('@google/genai', () => ({ GoogleGenAI: class { models = { generateContent: mocks.generateContent }; } }));

import { runGeminiDiagnosis } from '@/lib/gemini';
import { resetAiCache } from '@/lib/ai-cache';
import { normalizeBuildLog } from '@/lib/log-normalizer';
import { detectProject } from '@/lib/detect-project';
import { runDeterministicDiagnostics } from '@/lib/diagnostics';
import type { DiagnoseInput } from '@/lib/types';
import type { GitHubFile } from '@/lib/github/client';

const input: DiagnoseInput = { platform: 'github-actions', buildLog: 'x' };
const valid = {
  primaryDiagnosis: { title: 't', category: 'PEER_DEPENDENCY_CONFLICT', severity: 'high', confidence: 'high', summary: 's', whyItFails: 'w' },
  contributingFactors: [], repairPlan: [], suggestedPatches: [], verificationCommands: [], unresolvedQuestions: [], limitations: [],
};
const ok = () => ({ text: JSON.stringify(valid) });

const files: GitHubFile[] = [
  { path: 'package.json', content: JSON.stringify({ name: 'root', workspaces: ['packages/*'], scripts: { build: 'b' } }), size: 10 },
  { path: 'packages/ui/package.json', content: '{"name":"@acme/ui"}', size: 10 },
  { path: 'packages/web/package.json', content: '{"name":"@acme/web"}', size: 10 },
];

function run(rawLog: string, repo: GitHubFile[] = []) {
  const log = normalizeBuildLog(rawLog);
  const snapshot = repo.length ? detectProject(repo, 'x') : null;
  return runGeminiDiagnosis(input, log, snapshot, runDeterministicDiagnostics(log, repo, snapshot ?? {}), repo);
}
const modelsUsed = () => mocks.generateContent.mock.calls.map(c => c[0].model);

describe('Gemini tiered routing and caching', () => {
  beforeEach(() => { process.env.GEMINI_API_KEY = 'k'; resetAiCache(); });
  afterEach(() => { delete process.env.GEMINI_API_KEY; mocks.generateContent.mockReset(); });

  it('uses the fast model for an ordinary failure', async () => {
    mocks.generateContent.mockResolvedValueOnce(ok());
    const result = await run("Module not found: Can't resolve 'x'");
    expect(modelsUsed()).toEqual(['gemini-3.5-flash']);
    expect(result.meta).toMatchObject({ tier: 'fast', model: 'gemini-3.5-flash', cached: false });
  });

  it('uses the reasoning model for a cyclic multi-package deadlock', async () => {
    mocks.generateContent.mockResolvedValueOnce(ok());
    const result = await run('npm ERR! code ERESOLVE\nError: circular dependency between workspace packages', files);
    expect(modelsUsed()).toEqual(['gemini-2.5-pro']);
    expect(result.meta).toMatchObject({ tier: 'reasoning', model: 'gemini-2.5-pro' });
  });

  it('falls back to the fast model when the reasoning model fails', async () => {
    mocks.generateContent.mockRejectedValueOnce(Object.assign(new Error('overloaded'), { status: 503 })).mockResolvedValueOnce(ok());
    const result = await run('npm ERR! code ERESOLVE\nError: circular dependency between workspace packages', files);
    expect(modelsUsed()).toEqual(['gemini-2.5-pro', 'gemini-3.5-flash']);
    expect(result).toMatchObject({ state: 'used', usedAI: true });
    expect(result.meta).toMatchObject({ tier: 'reasoning', model: 'gemini-3.5-flash', fellBack: true });
  });

  it('keeps structure repair on the fast model even for a reasoning-tier diagnosis', async () => {
    mocks.generateContent.mockResolvedValueOnce({ text: JSON.stringify({ nope: true }) }).mockResolvedValueOnce(ok());
    await run('npm ERR! code ERESOLVE\nError: circular dependency between workspace packages', files);
    expect(modelsUsed()).toEqual(['gemini-2.5-pro', 'gemini-3.5-flash']);
  });

  it('serves an identical re-run from cache without calling the model', async () => {
    mocks.generateContent.mockResolvedValue(ok());
    const first = await run("Module not found: Can't resolve 'x'");
    const second = await run("Module not found: Can't resolve 'x'");
    expect(mocks.generateContent).toHaveBeenCalledTimes(1);
    expect(first.meta?.cached).toBe(false);
    expect(second).toMatchObject({ state: 'used', usedAI: true });
    expect(second.meta).toMatchObject({ cached: true });
    expect(second.report).toEqual(first.report);
  });

  it('does not cache failures', async () => {
    mocks.generateContent.mockRejectedValueOnce(Object.assign(new Error('x'), { status: 500 })).mockResolvedValueOnce(ok());
    expect((await run("Module not found: Can't resolve 'y'")).state).toBe('provider-error');
    expect((await run("Module not found: Can't resolve 'y'")).state).toBe('used');
    expect(mocks.generateContent).toHaveBeenCalledTimes(2);
  });

  it('misses the cache when the repository config changes', async () => {
    mocks.generateContent.mockResolvedValue(ok());
    await run('npm ERR! code ERESOLVE', files);
    await run('npm ERR! code ERESOLVE', [{ ...files[0], content: JSON.stringify({ name: 'root', workspaces: ['packages/*'], scripts: { build: 'changed' } }) }, files[1], files[2]]);
    expect(mocks.generateContent).toHaveBeenCalledTimes(2);
  });
});
