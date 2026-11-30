/** Joins class names, skipping falsy values. Component variants use full literal class strings so Tailwind can see them. */
export function cn(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ');
}
