import { describe, expect, it } from 'vitest';
import { formatSse, parseSseBuffer } from '@/lib/sse';
import { streamDiagnosis } from '@/lib/stream-client';
import type { DiagnoseEvent, DiagnoseResponse } from '@/lib/types';

describe('SSE framing', () => {
  it('formats an event with its type and JSON data', () => {
    expect(formatSse({ type: 'stage', stage: 'input', status: 'start', elapsedMs: 1 })).toBe(
      'event: stage\ndata: {"type":"stage","stage":"input","status":"start","elapsedMs":1}\n\n'
    );
  });

  it('parses events split across arbitrary chunk boundaries', () => {
    const wire = formatSse({ type: 'stage', stage: 'log', status: 'done', elapsedMs: 5 }) + formatSse({ type: 'stage', stage: 'checks', status: 'start', elapsedMs: 9 });
    const seen: unknown[] = [];
    let rest = '';
    for (let i = 0; i < wire.length; i += 7) {
      const out = parseSseBuffer(rest + wire.slice(i, i + 7));
      rest = out.rest;
      seen.push(...out.events);
    }
    expect(rest).toBe('');
    expect(seen).toEqual([
      { type: 'stage', stage: 'log', status: 'done', elapsedMs: 5 },
      { type: 'stage', stage: 'checks', status: 'start', elapsedMs: 9 },
    ]);
  });

  it('ignores comment lines and malformed frames', () => {
    const out = parseSseBuffer(': keep-alive\n\nevent: x\ndata: {not json}\n\nevent: stage\ndata: {"type":"stage","stage":"input","status":"done","elapsedMs":1}\n\n');
    expect(out.events).toHaveLength(1);
  });
});

function streamOf(chunks: string[]): Response {
  const enc = new TextEncoder();
  const body = new ReadableStream({
    start(c) { chunks.forEach(chunk => c.enqueue(enc.encode(chunk))); c.close(); },
  });
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

describe('streamDiagnosis client', () => {
  const input = { platform: 'local' as const, buildLog: 'x' };

  it('delivers events in order and asks the server for an event stream', async () => {
    const fetchMock = async (_url: string, init: RequestInit) => {
      expect((init.headers as Record<string, string>).Accept).toBe('text/event-stream');
      return streamOf([
        formatSse({ type: 'plan', stages: ['input', 'checks'], elapsedMs: 0 }),
        formatSse({ type: 'stage', stage: 'input', status: 'done', elapsedMs: 2 }),
        formatSse({ type: 'complete', response: { processingMs: 3 } as DiagnoseResponse, elapsedMs: 3 }),
      ]);
    };
    const seen: DiagnoseEvent[] = [];
    const result = await streamDiagnosis(input, e => seen.push(e), { fetchImpl: fetchMock as unknown as typeof fetch });
    expect(seen.map(e => e.type)).toEqual(['plan', 'stage', 'complete']);
    expect(result.processingMs).toBe(3);
  });

  it('turns a non-2xx JSON error into a thrown message', async () => {
    const fetchMock = async () => new Response(JSON.stringify({ error: { code: 'INVALID_INPUT', message: 'bad url' } }), { status: 400 });
    await expect(streamDiagnosis(input, () => {}, { fetchImpl: fetchMock as unknown as typeof fetch })).rejects.toThrow('bad url');
  });

  it('turns an in-stream error event into a thrown message', async () => {
    const fetchMock = async () => streamOf([formatSse({ type: 'error', error: { code: 'GITHUB_FETCH_FAILED', message: 'boom' } })]);
    await expect(streamDiagnosis(input, () => {}, { fetchImpl: fetchMock as unknown as typeof fetch })).rejects.toThrow('boom');
  });

  it('fails if the stream ends without a complete event', async () => {
    const fetchMock = async () => streamOf([formatSse({ type: 'plan', stages: ['input'], elapsedMs: 0 })]);
    await expect(streamDiagnosis(input, () => {}, { fetchImpl: fetchMock as unknown as typeof fetch })).rejects.toThrow(/ended/i);
  });
});
