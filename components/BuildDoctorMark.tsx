/**
 * BuildDoctorMark: the Syntax Pulse.
 * Dual code brackets (< >) bounding a diagnostic pulse. While analyzing, the pulse travels along its path.
 * Colors come from the token layer (fill-*, stroke-*), so the mark follows the theme.
 */

import { cn } from '@/lib/cn';

interface Props {
  className?: string;
  size?: number;
  isAnalyzing?: boolean;
}

export default function BuildDoctorMark({ className, size = 32, isAnalyzing = false }: Props) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 256 256"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      <rect width="256" height="256" rx="54" strokeWidth="10" className="fill-surface stroke-accent/25" />
      <path d="M96 64L36 128L96 192" strokeWidth="20" strokeLinecap="round" strokeLinejoin="round" className="stroke-accent" />
      <path d="M160 64L220 128L160 192" strokeWidth="20" strokeLinecap="round" strokeLinejoin="round" className="stroke-accent" />
      <path
        d="M76 128H104L118 84L138 172L152 128H180"
        strokeWidth="14"
        strokeLinecap="round"
        strokeLinejoin="round"
        className={cn('stroke-accent-hover', isAnalyzing && 'animate-telemetry [stroke-dasharray:24_48]')}
      />
    </svg>
  );
}
