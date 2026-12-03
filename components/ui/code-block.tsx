import { cn } from '@/lib/cn';

const BLOCK =
  'm-0 overflow-x-auto rounded-control border border-line bg-sunken p-4 font-mono text-xs leading-relaxed whitespace-pre text-fg';

/** Scrollable code region. tabIndex makes it keyboard-scrollable, and the label names it for screen readers. */
export function CodeBlock({ label, children, className }: { label: string; children: string; className?: string }) {
  return (
    <pre tabIndex={0} aria-label={label} className={cn(BLOCK, className)}>
      <code>{children}</code>
    </pre>
  );
}

interface DiffLine {
  kind: 'add' | 'del' | 'ctx' | 'hunk';
  text: string;
  oldNo?: number;
  newNo?: number;
}

/** Parses a unified diff into numbered lines, using each hunk header for the starting line numbers. */
export function parseDiff(diff: string): { lines: DiffLine[]; added: number; removed: number } {
  const lines: DiffLine[] = [];
  let oldNo = 0;
  let newNo = 0;
  let added = 0;
  let removed = 0;
  for (const raw of diff.split('\n')) {
    if (raw.startsWith('--- ') || raw.startsWith('+++ ')) continue;
    const hunk = /^@@ -(\d+),?\d* \+(\d+),?\d* @@/.exec(raw);
    if (hunk) {
      oldNo = Number(hunk[1]);
      newNo = Number(hunk[2]);
      lines.push({ kind: 'hunk', text: raw });
    } else if (raw.startsWith('+')) {
      lines.push({ kind: 'add', text: raw.slice(1), newNo: newNo++ });
      added++;
    } else if (raw.startsWith('-')) {
      lines.push({ kind: 'del', text: raw.slice(1), oldNo: oldNo++ });
      removed++;
    } else if (raw.length > 0) {
      lines.push({ kind: 'ctx', text: raw.slice(1), oldNo: oldNo++, newNo: newNo++ });
    }
  }
  return { lines, added, removed };
}

/**
 * A unified diff drawn like a code review: file header with counts, line numbers, a +/- gutter.
 * Additions and removals carry a tinted row and their marker, so they read without color too.
 */
export function DiffBlock({ label, file, diff }: { label: string; file: string; diff: string }) {
  const { lines, added, removed } = parseDiff(diff);
  return (
    <div className="overflow-hidden rounded-control border border-line bg-sunken">
      <div className="flex items-center justify-between gap-4 border-b border-line px-4 py-2 font-mono text-xs">
        <span className="min-w-0 truncate text-fg">{file}</span>
        <span className="shrink-0 tabular-nums">
          <span className="text-low">+{added}</span> <span className="text-critical">−{removed}</span>
        </span>
      </div>
      <pre tabIndex={0} aria-label={label} className="m-0 overflow-x-auto py-2 font-mono text-xs leading-6 whitespace-pre text-fg">
        <code className="block min-w-max">
          {lines.map((line, index) => (
            <span
              key={index}
              className={cn('flex', line.kind === 'add' && 'bg-low/10', line.kind === 'del' && 'bg-critical/10', line.kind === 'hunk' && 'text-fg-muted')}
            >
              <span aria-hidden className="w-12 shrink-0 pr-2 text-right text-fg-muted tabular-nums select-none">
                {line.kind === 'hunk' ? '' : (line.oldNo ?? '')}
              </span>
              <span aria-hidden className="w-12 shrink-0 pr-2 text-right text-fg-muted tabular-nums select-none">
                {line.kind === 'hunk' ? '' : (line.newNo ?? '')}
              </span>
              <span aria-hidden className={cn('w-6 shrink-0 text-center select-none', line.kind === 'add' && 'text-low', line.kind === 'del' && 'text-critical')}>
                {line.kind === 'add' ? '+' : line.kind === 'del' ? '−' : ''}
              </span>
              <span className="pr-4">{line.kind === 'hunk' ? line.text : line.text || ' '}</span>
            </span>
          ))}
        </code>
      </pre>
    </div>
  );
}
