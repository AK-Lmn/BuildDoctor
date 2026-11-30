/** Browser client for POST /api/diagnose over Server-Sent Events. */

import { parseSseBuffer } from './sse';
import type { DiagnoseEvent, DiagnoseInput, DiagnoseResponse } from './types';

export interface StreamOptions {
  signal?: AbortSignal;
  /** Injected in tests. */
  fetchImpl?: typeof fetch;
}

export async function streamDiagnosis(
  input: DiagnoseInput,
  onEvent: (event: DiagnoseEvent) => void,
  options: StreamOptions = {}
): Promise<DiagnoseResponse> {
  const doFetch = options.fetchImpl ?? fetch;
  const response = await doFetch('/api/diagnose', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
    body: JSON.stringify(input),
    signal: options.signal,
  });

  const contentType = response.headers.get('content-type') ?? '';

  // Validation failures arrive as ordinary JSON with a 4xx/5xx status.
  if (!response.ok) {
    const data = (await response.json().catch(() => null)) as { error?: { message?: string } } | null;
    throw new Error(data?.error?.message ?? 'An unexpected error occurred');
  }

  // A proxy that does not support streaming may still answer with the finished JSON.
  if (contentType.includes('application/json')) {
    const data = (await response.json()) as DiagnoseResponse;
    onEvent({ type: 'complete', response: data, elapsedMs: data.processingMs });
    return data;
  }

  if (!response.body) throw new Error('The analysis stream could not be opened.');

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let complete: DiagnoseResponse | null = null;

  const handle = (event: DiagnoseEvent) => {
    if (event.type === 'error') throw new Error(event.error.message);
    if (event.type === 'complete') complete = event.response;
    onEvent(event);
  };

  while (true) {
    const { value, done } = await reader.read();
    if (value) {
      const parsed = parseSseBuffer(buffer + decoder.decode(value, { stream: true }));
      buffer = parsed.rest;
      parsed.events.forEach(handle);
    }
    if (done) break;
  }
  // Flush a final frame that was not terminated by a blank line.
  parseSseBuffer(buffer + '\n\n').events.forEach(handle);

  if (!complete) throw new Error('The analysis stream ended before a result was returned.');
  return complete;
}
