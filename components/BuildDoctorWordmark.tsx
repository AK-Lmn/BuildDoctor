import BuildDoctorMark from '@/components/BuildDoctorMark';
import { cn } from '@/lib/cn';

interface Props {
  className?: string;
  size?: 'sm' | 'md' | 'lg';
  isAnalyzing?: boolean;
  showVersion?: boolean;
}

const SIZES = {
  sm: { mark: 24, name: 'text-base', sub: 'text-xs' },
  md: { mark: 36, name: 'text-lg', sub: 'text-sm' },
  lg: { mark: 44, name: 'text-2xl', sub: 'text-sm' },
};

export default function BuildDoctorWordmark({ className, size = 'md', isAnalyzing = false, showVersion = true }: Props) {
  const s = SIZES[size];

  return (
    <div className={cn('inline-flex items-center gap-3 select-none', className)}>
      <BuildDoctorMark size={s.mark} isAnalyzing={isAnalyzing} />
      <div className="flex min-w-0 flex-col">
        <div className="flex items-center gap-2">
          <span className={cn('leading-tight font-extrabold tracking-tight text-fg', s.name)}>
            Build<span className="text-accent-text">Doctor</span>
          </span>
          {showVersion && (
            <span className="rounded-full border border-line-strong px-2 font-mono text-xs leading-5 text-accent-text">v2.1</span>
          )}
        </div>
        <span className={cn('leading-snug text-fg-muted', s.sub)}>Build error diagnosis and fix plans</span>
      </div>
    </div>
  );
}
