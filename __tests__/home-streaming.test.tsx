import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import HomePage from '@/app/page';
import { formatSse } from '@/lib/sse';
import type { DeterministicFinding, DiagnoseEvent, DiagnoseResponse } from '@/lib/types';

const finding: DeterministicFinding = {
  id: 'det-log-module-not-found', ruleId: 'log-module-not-found', category: 'MODULE_NOT_FOUND', severity: 'critical', confidence: 'high',
  title: 'Module not found error', summary: 's', evidence: [], recommendedAction: 'Check the import path.',
};

const report: DiagnoseResponse['report'] = {
  status: 'partial',
  primaryDiagnosis: { title: 'Module not found error', category: 'MODULE_NOT_FOUND', severity: 'critical', confidence: 'high', summary: 'sum', whyItFails: 'why' },
  evidence: [], contributingFactors: [], repairPlan: [], suggestedPatches: [], verificationCommands: [], unresolvedQuestions: [], limitations: [], usedAI: false,
};
const response = (over: Partial<DiagnoseResponse> = {}): DiagnoseResponse => ({
  deterministicFindings: [finding], report, filesInspected: [], aiUsed: false, aiSynthesisState: 'pending', processingMs: 4, ...over,
});

/** A response whose body we feed by hand, so the test controls exactly when each event "happens". */
function controllableStream() {
  const encoder = new TextEncoder();
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start(c) { controller = c; } });
  return {
    response: new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } }),
    push: (event: DiagnoseEvent) => act(async () => { controller.enqueue(encoder.encode(formatSse(event))); await Promise.resolve(); }),
    close: () => act(async () => { controller.close(); await Promise.resolve(); }),
    /** What a real fetch does to its body when the request is aborted. */
    abort: () => controller.error(new DOMException('Aborted', 'AbortError')),
  };
}

describe('Home page shows real, event-driven progress', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  it('advances stages only when events arrive, lists findings as they stream, then swaps in the AI result', async () => {
    const stream = controllableStream();
    vi.stubGlobal('fetch', vi.fn(async () => stream.response));
    const user = userEvent.setup();
    render(<HomePage />);

    await user.type(screen.getByLabelText(/build log/i, { selector: 'textarea' }), "Module not found: Can't resolve 'x'");
    await user.click(screen.getByRole('button', { name: /diagnose/i }));

    // Nothing has been announced yet, so no stage can be shown as progressing.
    expect(screen.queryByText('Parsing build log')).not.toBeInTheDocument();

    await stream.push({ type: 'plan', stages: ['input', 'log', 'checks', 'synthesis'], elapsedMs: 0 });
    expect(await screen.findByText('Checking input')).toBeInTheDocument();
    expect(screen.getByText('Synthesizing fix plan')).toBeInTheDocument(); // announced up front, shown as pending
    expect(screen.queryByText('Fix plan ready')).not.toBeInTheDocument(); // never claimed done early

    // Time passing must not move progress. (The old UI advanced a stage every 2.5s on a timer.)
    vi.useFakeTimers();
    await act(async () => { vi.advanceTimersByTime(30_000); });
    vi.useRealTimers();
    expect(document.querySelectorAll('[data-status="done"], [data-status="active"]')).toHaveLength(0);

    await stream.push({ type: 'stage', stage: 'input', status: 'done', elapsedMs: 1 });
    await stream.push({ type: 'stage', stage: 'log', status: 'start', elapsedMs: 2 });
    expect(await screen.findByText('Input accepted')).toBeInTheDocument();
    expect(screen.getByText('Parsing build log')).toBeInTheDocument();

    await stream.push({ type: 'findings', source: 'log', findings: [finding], elapsedMs: 9 });
    expect(await screen.findByText('Module not found error')).toBeInTheDocument();

    await stream.push({ type: 'preliminary', response: response(), elapsedMs: 20 });
    expect(await screen.findByText(/Synthesizing the fix plan with AI/i)).toBeInTheDocument();
    expect(screen.getByText('Partial diagnosis')).toBeInTheDocument();

    await stream.push({
      type: 'complete', elapsedMs: 900,
      response: response({ aiUsed: true, aiSynthesisState: 'used', aiMeta: { tier: 'fast', model: 'gemini-3.5-flash', reason: 'r', cached: false, fellBack: false }, report: { ...report, usedAI: true } }),
    });
    await stream.close();
    await waitFor(() => expect(screen.queryByText(/Synthesizing the fix plan with AI/i)).not.toBeInTheDocument());
    expect(screen.getByText(/gemini-3\.5-flash \(fast\)/)).toBeInTheDocument();

  });

  it('shows GitHub rate-limit status only for repository runs, and only once the server has reported it', async () => {
    const stream = controllableStream();
    vi.stubGlobal('fetch', vi.fn(async () => stream.response));
    const user = userEvent.setup();
    render(<HomePage />);
    await user.type(screen.getByLabelText(/repository url/i), 'https://github.com/o/r');
    await user.click(screen.getByRole('button', { name: /diagnose/i }));
    await stream.push({ type: 'plan', stages: ['input', 'repository', 'tree', 'files', 'checks', 'synthesis'], elapsedMs: 0 });

    expect(await screen.findByText('Fetching repository metadata')).toBeInTheDocument();
    expect(screen.queryByText(/GitHub:/)).not.toBeInTheDocument(); // not known yet, so not claimed

    await stream.push({ type: 'github', rateLimit: { remaining: 4987, limit: 5000, authenticated: true }, elapsedMs: 300 });
    expect(await screen.findByText('GitHub: authenticated, 4,987 of 5,000 left')).toBeInTheDocument();

    await stream.push({ type: 'github', rateLimit: { remaining: 12, limit: 60, authenticated: false }, elapsedMs: 320 });
    expect(await screen.findByText('GitHub: public limit, 12 of 60 left')).toBeInTheDocument();
    await stream.close();
  });

  it('never mentions GitHub on a log-only run', async () => {
    const stream = controllableStream();
    vi.stubGlobal('fetch', vi.fn(async () => stream.response));
    const user = userEvent.setup();
    render(<HomePage />);
    await user.type(screen.getByLabelText(/build log/i, { selector: 'textarea' }), 'error TS2339: x');
    await user.click(screen.getByRole('button', { name: /diagnose/i }));
    await stream.push({ type: 'plan', stages: ['input', 'log', 'checks', 'synthesis'], elapsedMs: 0 });
    await screen.findByText('Parsing build log');
    expect(screen.queryByText(/GitHub:/)).not.toBeInTheDocument();
    await stream.close();
  });

  it('shows the server error message when the stream reports a failure', async () => {
    const stream = controllableStream();
    vi.stubGlobal('fetch', vi.fn(async () => stream.response));
    const user = userEvent.setup();
    render(<HomePage />);
    await user.type(screen.getByLabelText(/repository url/i), 'https://github.com/o/r');
    await user.click(screen.getByRole('button', { name: /diagnose/i }));
    await stream.push({ type: 'plan', stages: ['input', 'repository', 'tree', 'files', 'checks', 'synthesis'], elapsedMs: 0 });
    await stream.push({ type: 'error', error: { code: 'REPOSITORY_NOT_FOUND', message: 'Repository not found or is not public' } });
    await stream.close();
    expect(await screen.findByRole('alert')).toHaveTextContent('Repository not found or is not public');
  });

  it('keeps the deterministic report on screen when the stream fails after it was shown', async () => {
    const stream = controllableStream();
    vi.stubGlobal('fetch', vi.fn(async () => stream.response));
    const user = userEvent.setup();
    render(<HomePage />);
    await user.type(screen.getByLabelText(/build log/i, { selector: 'textarea' }), "Module not found: Can't resolve 'x'");
    await user.click(screen.getByRole('button', { name: /diagnose/i }));
    await stream.push({ type: 'plan', stages: ['input', 'log', 'checks', 'synthesis'], elapsedMs: 0 });
    await stream.push({ type: 'preliminary', response: response(), elapsedMs: 20 });
    expect(await screen.findByText('Partial diagnosis')).toBeInTheDocument();

    await stream.push({ type: 'error', error: { code: 'INTERNAL_ERROR', message: 'Request timed out' } });
    await stream.close();

    expect(await screen.findByText(/AI synthesis did not finish: Request timed out/)).toBeInTheDocument();
    expect(screen.getByText('Partial diagnosis')).toBeInTheDocument(); // the report survived
    expect(screen.queryByText(/Couldn't complete diagnosis/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Synthesizing the fix plan with AI/)).not.toBeInTheDocument();
  });

  it('cancel aborts the request and returns to the form', async () => {
    const stream = controllableStream();
    let signal: AbortSignal | undefined;
    vi.stubGlobal('fetch', vi.fn(async (_u: string, init: RequestInit) => {
      signal = init.signal as AbortSignal;
      signal.addEventListener('abort', () => stream.abort());
      return stream.response;
    }));
    const user = userEvent.setup();
    render(<HomePage />);
    await user.type(screen.getByLabelText(/build log/i, { selector: 'textarea' }), 'error TS2339: x');
    await user.click(screen.getByRole('button', { name: /diagnose/i }));
    await stream.push({ type: 'plan', stages: ['input', 'checks', 'synthesis'], elapsedMs: 0 });
    await user.click(await screen.findByRole('button', { name: /cancel analysis/i }));
    expect(signal?.aborted).toBe(true);
    expect(await screen.findByRole('button', { name: /diagnose/i })).toBeInTheDocument();
  });
});
