import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ generateContent: vi.fn() }));
vi.mock('@google/genai', () => ({ GoogleGenAI: class { models = { generateContent: mocks.generateContent }; } }));

import { runGeminiDiagnosis, buildDeterministicReport } from '@/lib/gemini';
import { runDeterministicDiagnostics } from '@/lib/diagnostics';
import { detectProject } from '@/lib/detect-project';
import { toSuggestedPatches } from '@/lib/patches';
import { AI_PATCH_LABEL, DiagnosisReport } from '@/lib/types';
import type { DiagnoseInput } from '@/lib/types';
import type { GitHubFile } from '@/lib/github/client';

const input: DiagnoseInput = { platform: 'local', buildLog: 'build failed' };
const aiPatch = { file: 'src/index.ts', rationale: 'guess', before: 'a', after: 'b', confidence: 'low' };
const aiResponse = {
  primaryDiagnosis: { title: 'Missing build script', category: 'BUILD_SCRIPT_MISSING', severity: 'critical', confidence: 'high', summary: 's', whyItFails: 'w' },
  contributingFactors: [], repairPlan: [], suggestedPatches: [aiPatch], verificationCommands: [], unresolvedQuestions: [], limitations: [],
};

const pkg = JSON.stringify({ name: 'app', scripts: { dev: 'next dev' }, dependencies: { next: '^15' } }, null, 2) + '\n';
const repoFiles: GitHubFile[] = [{ path: 'package.json', content: pkg, size: pkg.length }, { path: 'src/index.ts', content: 'export {}', size: 9 }];
const findings = () => runDeterministicDiagnostics(null, repoFiles, detectProject(repoFiles, 'x'));

describe('patch policy: deterministic rules own patches, AI only explains', () => {
  afterEach(() => { delete process.env.GEMINI_API_KEY; mocks.generateContent.mockReset(); });

  it('turns rule patches into verified suggested patches carrying the unified diff', () => {
    const patches = toSuggestedPatches(findings());
    expect(patches[0]).toMatchObject({ source: 'rule', ruleId: 'missing-build-script', file: 'package.json', op: 'modify' });
    expect(patches[0].diff).toContain('+++ b/package.json');
    expect(patches[0].after).toContain('"build": "next build"');
    expect(patches[0].label).toBeUndefined();
  });

  it('deterministic report surfaces rule patches, per-finding steps and their commands', () => {
    const report = buildDeterministicReport(findings());
    DiagnosisReport.parse(report);
    expect(report.suggestedPatches.map(p => p.source)).toEqual(['rule']);
    expect(report.repairPlan[0].files).toEqual(['package.json']);
    expect(report.repairPlan[0].commands).toEqual(['npm run build']);
  });

  it('drops AI-authored patches when a repository was analyzed, keeping rule patches', async () => {
    process.env.GEMINI_API_KEY = 'k';
    mocks.generateContent.mockResolvedValueOnce({ text: JSON.stringify(aiResponse) });
    const result = await runGeminiDiagnosis(input, null, detectProject(repoFiles, 'x'), findings(), repoFiles);
    expect(result.state).toBe('used');
    expect(result.report.suggestedPatches.map(p => p.source)).toEqual(['rule']);
    expect(JSON.stringify(result.report.suggestedPatches)).not.toContain('guess');
  });

  it('keeps AI patches for log-only runs, clearly labeled as unverified', async () => {
    process.env.GEMINI_API_KEY = 'k';
    mocks.generateContent.mockResolvedValueOnce({ text: JSON.stringify(aiResponse) });
    const result = await runGeminiDiagnosis(input, null, null, [], []);
    expect(result.report.suggestedPatches).toHaveLength(1);
    expect(result.report.suggestedPatches[0]).toMatchObject({ source: 'ai', file: 'src/index.ts', label: AI_PATCH_LABEL });
    expect(AI_PATCH_LABEL).toBe('AI-suggested, not verified — check before running.');
  });

  it('tells the model not to author patches when a repository is present', async () => {
    process.env.GEMINI_API_KEY = 'k';
    mocks.generateContent.mockResolvedValueOnce({ text: JSON.stringify(aiResponse) });
    await runGeminiDiagnosis(input, null, detectProject(repoFiles, 'x'), findings(), repoFiles);
    const prompt = mocks.generateContent.mock.calls[0][0].contents as string;
    expect(prompt).toContain('Do NOT output suggestedPatches');
    expect(prompt).toContain('missing-build-script');
  });
});
