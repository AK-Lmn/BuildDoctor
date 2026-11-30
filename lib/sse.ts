/** Server-Sent Events framing shared by the route (encode) and the browser client (decode). */

import type { DiagnoseEvent } from './types';

export function formatSse(event: DiagnoseEvent): string {
  return `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
}

/**
 * Parses as many complete frames as `buffer` contains and returns the unconsumed remainder.
 * Frames with unparseable data and comment lines (": keep-alive") are skipped.
 */
export function parseSseBuffer(buffer: string): { events: DiagnoseEvent[]; rest: string } {
  const events: DiagnoseEvent[] = [];
  const frames = buffer.replace(/\r\n/g, '\n').split('\n\n');
  const rest = frames.pop() ?? '';
  for (const frame of frames) {
    const data = frame
      .split('\n')
      .filter(line => line.startsWith('data:'))
      .map(line => line.slice(5).replace(/^ /, ''))
      .join('\n');
    if (!data) continue;
    try {
      const parsed = JSON.parse(data) as DiagnoseEvent;
      if (parsed && typeof parsed.type === 'string') events.push(parsed);
    } catch {
      // Ignore malformed frames; the stream itself stays usable.
    }
  }
  return { events, rest };
}
