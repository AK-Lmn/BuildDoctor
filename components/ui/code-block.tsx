import { cn } from '@/lib/cn';

const BLOCK =
  'm-0 overflow-x-auto rounded-control border border-line bg-sunken p-3 font-mono text-xs leading-relaxed whitespace-pre';

/** Scrollable code region. tabIndex makes it keyboard-scrollable, and the label names it for screen readers. */
export function CodeBlock({
  label,
  children,
  tone = 'plain',
  className,
}: {
  label: string;
  children: string;
  tone?: 'plain' | 'command';
  className?: string;
}) {
  return (
    <pre tabIndex={0} aria-label={label} className={cn(BLOCK, tone === 'command' ? 'text-low' : 'text-fg', className)}>
      <code>{children}</code>
    </pre>
  );
}

/** A unified diff: additions, removals and hunk headers differ by color and by their leading marker. */
export function DiffBlock({ label, diff }: { label: string; diff: string }) {
  return (
    <pre tabIndex={0} aria-label={label} className={cn(BLOCK, 'text-fg')}>
      <code>
        {diff.split('\n').map((line, index) => (
          <span
            key={index}
            className={cn(
              'block',
              line.startsWith('+') && !line.startsWith('+++') && 'bg-low/10 text-low',
              line.startsWith('-') && !line.startsWith('---') && 'bg-critical/10 text-critical',
              line.startsWith('@@') && 'text-info'
            )}
          >
            {line || ' '}
          </span>
        ))}
      </code>
    </pre>
  );
}
