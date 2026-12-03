import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { DiffBlock, parseDiff } from '@/components/ui/code-block';

const diff = ['--- a/package.json', '+++ b/package.json', '@@ -3,4 +3,5 @@', ' "scripts": {', '-  "dev": "next dev"', '+  "dev": "next dev",', '+  "build": "next build"', ' }'].join('\n');

describe('diff drawn like a code review', () => {
  it('numbers old and new lines from the hunk header and counts changes', () => {
    const { lines, added, removed } = parseDiff(diff);
    expect(added).toBe(2);
    expect(removed).toBe(1);
    expect(lines.map(l => [l.kind, l.oldNo, l.newNo])).toEqual([
      ['hunk', undefined, undefined],
      ['ctx', 3, 3],
      ['del', 4, undefined],
      ['add', undefined, 4],
      ['add', undefined, 5],
      ['ctx', 5, 6],
    ]);
  });

  it('renders the file header with counts and a keyboard-scrollable, named code region', () => {
    render(<DiffBlock label="Unified diff for package.json" file="package.json" diff={diff} />);
    expect(screen.getByText('package.json')).toBeInTheDocument();
    expect(screen.getByText('+2')).toBeInTheDocument();
    expect(screen.getByText('−1')).toBeInTheDocument();
    expect(screen.getByLabelText('Unified diff for package.json')).toHaveAttribute('tabindex', '0');
  });

  it('keeps gutters out of the accessible text so a screen reader hears code, not line numbers', () => {
    const { container } = render(<DiffBlock label="d" file="f" diff={diff} />);
    const gutters = container.querySelectorAll('pre [aria-hidden="true"]');
    expect(gutters.length).toBeGreaterThan(0);
  });
});
