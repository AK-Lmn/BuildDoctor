import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';

export function Card({ children, className, labelledBy }: { children: ReactNode; className?: string; labelledBy?: string }) {
  return (
    <section aria-labelledby={labelledBy} className={cn('rounded-card border border-line bg-surface p-5 shadow-card sm:p-6', className)}>
      {children}
    </section>
  );
}

export function SectionTitle({ children, id }: { children: ReactNode; id?: string }) {
  return (
    <h2 id={id} className="mb-4 font-mono text-sm font-bold tracking-wide text-accent-text uppercase">
      {children}
    </h2>
  );
}
