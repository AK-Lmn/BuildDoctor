'use client';

import { Check, ChevronDown } from 'lucide-react';
import { Select as RadixSelect } from 'radix-ui';

interface Option {
  value: string;
  label: string;
}

interface Props {
  id: string;
  value: string;
  onValueChange: (value: string) => void;
  options: readonly Option[];
}

/**
 * Listbox built on Radix Select: full keyboard support (arrows, Home/End, type-ahead, Enter, Escape),
 * focus management and screen reader roles. Never a native <select>.
 */
export function Select({ id, value, onValueChange, options }: Props) {
  return (
    <RadixSelect.Root value={value} onValueChange={onValueChange}>
      <RadixSelect.Trigger
        id={id}
        className="flex min-h-11 w-full items-center justify-between gap-2 rounded-control border border-line-strong bg-sunken px-4 py-3 text-left text-base text-fg transition-colors duration-150 hover:border-fg-muted data-[state=open]:border-fg-muted"
      >
        <RadixSelect.Value />
        <RadixSelect.Icon>
          <ChevronDown aria-hidden className="size-4 text-fg-muted" />
        </RadixSelect.Icon>
      </RadixSelect.Trigger>
      <RadixSelect.Portal>
        <RadixSelect.Content
          position="popper"
          sideOffset={6}
          className="z-50 w-(--radix-select-trigger-width) overflow-hidden rounded-control border border-line-strong bg-raised"
        >
          <RadixSelect.Viewport className="p-1">
            {options.map(option => (
              <RadixSelect.Item
                key={option.value}
                value={option.value}
                className="flex min-h-11 cursor-pointer items-center justify-between gap-2 rounded-control px-3 text-base text-fg outline-none data-[highlighted]:bg-fg/10"
              >
                <RadixSelect.ItemText>{option.label}</RadixSelect.ItemText>
                <RadixSelect.ItemIndicator>
                  <Check aria-hidden className="size-4" />
                </RadixSelect.ItemIndicator>
              </RadixSelect.Item>
            ))}
          </RadixSelect.Viewport>
        </RadixSelect.Content>
      </RadixSelect.Portal>
    </RadixSelect.Root>
  );
}
