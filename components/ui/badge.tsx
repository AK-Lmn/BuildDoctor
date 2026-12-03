import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';

export type Tone = 'critical' | 'high' | 'medium' | 'low' | 'info' | 'neutral';

const TONES: Record<Tone, string> = {
  critical: 'text-critical',
  high: 'text-high',
  medium: 'text-medium',
  low: 'text-low',
  info: 'text-info',
  neutral: 'text-fg-muted',
};

/**
 * A status as a colored dot and a word. Quiet by design: no fill, no border.
 * The word is always shown, so color never carries the meaning alone.
 */
export function Badge({ tone = 'neutral', children, className }: { tone?: Tone; children: ReactNode; className?: string }) {
  return (
    <span className={cn('inline-flex items-center gap-2 text-sm font-medium whitespace-nowrap', TONES[tone], className)}>
      <span aria-hidden className="size-2 shrink-0 rounded-full bg-current" />
      {children}
    </span>
  );
}

/** Plain mono text for identifiers such as a category or a rule id. */
export function Tag({ children, className }: { children: ReactNode; className?: string }) {
  return <span className={cn('font-mono text-xs text-fg-muted', className)}>{children}</span>;
}

/** Severity and risk words map onto the same palette. */
export function toneFor(level: string): Tone {
  if (level === 'critical' || level === 'high' || level === 'medium' || level === 'low') return level;
  return 'neutral';
}
