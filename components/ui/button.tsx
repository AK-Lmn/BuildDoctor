import type { ButtonHTMLAttributes } from 'react';
import { Loader2 } from 'lucide-react';
import { Slot } from 'radix-ui';
import { cn } from '@/lib/cn';

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger';

const VARIANTS: Record<Variant, string> = {
  primary: 'bg-accent text-on-accent hover:bg-accent-hover active:bg-accent-active',
  secondary:
    'border border-line-strong bg-transparent text-fg hover:bg-raised hover:border-accent aria-pressed:border-accent aria-pressed:bg-accent/20',
  ghost: 'bg-transparent text-fg-muted hover:bg-raised hover:text-fg',
  danger: 'bg-critical text-on-critical hover:brightness-110 active:brightness-95',
};

interface Props extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  /** Shows a spinner, sets aria-busy and blocks further clicks. */
  loading?: boolean;
  /** Render as the child element (e.g. a link) while keeping the button styling. */
  asChild?: boolean;
  /** Fully rounded, for example chips. */
  pill?: boolean;
}

/**
 * The one button. 44px minimum target, visible focus ring (global), and every state styled:
 * default, hover, focus, active, disabled, loading, selected (aria-pressed) and danger.
 */
export function Button({
  variant = 'secondary',
  loading = false,
  asChild = false,
  pill = false,
  className,
  disabled,
  children,
  type = 'button',
  ...props
}: Props) {
  const Comp = asChild ? Slot.Root : 'button';
  return (
    <Comp
      {...(asChild ? {} : { type })}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={cn(
        'inline-flex min-h-11 min-w-11 items-center justify-center gap-2 px-4 text-sm font-semibold whitespace-nowrap',
        'transition-colors duration-150 motion-safe:active:translate-y-px',
        'disabled:cursor-not-allowed disabled:opacity-60',
        pill ? 'rounded-full' : 'rounded-control',
        VARIANTS[variant],
        className
      )}
      {...props}
    >
      {asChild ? (
        children
      ) : (
        <>
          {loading && <Loader2 aria-hidden className="size-4 animate-spin-fast" />}
          {children}
        </>
      )}
    </Comp>
  );
}
