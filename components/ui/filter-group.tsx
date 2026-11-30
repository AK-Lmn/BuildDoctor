'use client';

import { ToggleGroup } from 'radix-ui';

interface Props<T extends string> {
  label: string;
  value: T;
  onValueChange: (value: T) => void;
  options: ReadonlyArray<{ value: T; label: string }>;
}

/** Single-choice filter: one tab stop, arrow keys move between options, exactly one is always selected. */
export function FilterGroup<T extends string>({ label, value, onValueChange, options }: Props<T>) {
  return (
    <ToggleGroup.Root
      type="single"
      value={value}
      // Radix reports '' when the active item is pressed again; a filter must always have a selection.
      onValueChange={next => next && onValueChange(next as T)}
      aria-label={label}
      className="flex flex-wrap gap-2"
    >
      {options.map(option => (
        <ToggleGroup.Item
          key={option.value}
          value={option.value}
          className="inline-flex min-h-11 items-center justify-center rounded-control border border-line-strong px-3.5 text-sm font-medium whitespace-nowrap text-fg-muted transition-colors duration-150 hover:border-accent hover:bg-raised hover:text-fg data-[state=on]:border-accent data-[state=on]:bg-accent/20 data-[state=on]:text-fg"
        >
          {option.label}
        </ToggleGroup.Item>
      ))}
    </ToggleGroup.Root>
  );
}
