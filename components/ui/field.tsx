import type { InputHTMLAttributes, ReactNode, TextareaHTMLAttributes } from 'react';
import { Label } from 'radix-ui';
import { cn } from '@/lib/cn';

const CONTROL =
  'w-full min-h-11 rounded-control border border-line-strong bg-sunken px-3.5 py-2.5 text-base text-fg ' +
  'transition-colors duration-150 hover:border-accent focus-visible:border-accent ' +
  'aria-[invalid=true]:border-critical disabled:cursor-not-allowed disabled:opacity-60';

export function TextInput({ className, ...props }: InputHTMLAttributes<HTMLInputElement>) {
  return <input className={cn(CONTROL, className)} {...props} />;
}

export function TextArea({ className, ...props }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea className={cn(CONTROL, 'resize-y leading-relaxed', className)} {...props} />;
}

interface FieldProps {
  id: string;
  label: ReactNode;
  /** Short qualifier rendered next to the label, e.g. "optional". */
  note?: ReactNode;
  hint?: ReactNode;
  error?: string;
  /** Extra content on the label row (counters, buttons). */
  aside?: ReactNode;
  children: ReactNode;
}

/** Label, control, hint and error as one unit. The hint and error ids are `${id}-hint` / `${id}-error`. */
export function Field({ id, label, note, hint, error, aside, children }: FieldProps) {
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <Label.Root htmlFor={id} className="text-sm font-semibold text-fg">
          {label}
          {note && <span className="ml-2 font-normal text-fg-muted">{note}</span>}
        </Label.Root>
        {aside}
      </div>
      {children}
      {hint && (
        <p id={`${id}-hint`} className="text-sm text-fg-muted">
          {hint}
        </p>
      )}
      {error && (
        <p id={`${id}-error`} role="alert" className="text-sm font-medium text-critical">
          {error}
        </p>
      )}
    </div>
  );
}
