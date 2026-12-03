import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';

/** A raised surface. Reserved for the few blocks that carry the result: the diagnosis, the plan, the fix. */
export function Card({ children, className, labelledBy }: { children: ReactNode; className?: string; labelledBy?: string }) {
  return (
    <section aria-labelledby={labelledBy} className={cn('rounded-card border border-line bg-surface p-5 sm:p-6', className)}>
      {children}
    </section>
  );
}

/** Supporting content: separated by a hairline, no surface. */
export function Section({ children, className, labelledBy }: { children: ReactNode; className?: string; labelledBy?: string }) {
  return (
    <section aria-labelledby={labelledBy} className={cn('border-t border-line pt-6', className)}>
      {children}
    </section>
  );
}

export function SectionTitle({ children, id }: { children: ReactNode; id?: string }) {
  return (
    <h2 id={id} className="mb-4 text-base font-medium text-fg">
      {children}
    </h2>
  );
}
