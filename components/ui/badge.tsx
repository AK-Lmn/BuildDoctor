import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';

export type Tone = 'critical' | 'high' | 'medium' | 'low' | 'info' | 'accent' | 'neutral';

const TONES: Record<Tone, string> = {
  critical: 'border-critical/50 bg-critical/10 text-critical',
  high: 'border-high/50 bg-high/10 text-high',
  medium: 'border-medium/50 bg-medium/10 text-medium',
  low: 'border-low/50 bg-low/10 text-low',
  info: 'border-info/50 bg-info/10 text-info',
  accent: 'border-accent/50 bg-accent/10 text-accent-text',
  neutral: 'border-line-strong bg-raised text-fg-muted',
};

export function Badge({ tone = 'neutral', children, className }: { tone?: Tone; children: ReactNode; className?: string }) {
  return (
    <span
      className={cn(
        'inline-flex items-center rounded-control border px-2 py-0.5 text-xs font-semibold tracking-wide whitespace-nowrap uppercase',
        TONES[tone],
        className
      )}
    >
      {children}
    </span>
  );
}

/** Severity and risk words map onto the same palette. Color never carries meaning alone: the word is always shown. */
export function toneFor(level: string): Tone {
  if (level === 'critical' || level === 'high' || level === 'medium' || level === 'low') return level;
  return 'neutral';
}
