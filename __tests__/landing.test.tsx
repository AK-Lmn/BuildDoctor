import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import HomePage from '@/app/page';
import DiagnoseForm from '@/components/DiagnoseForm';
import SampleResult from '@/components/SampleResult';

describe('the form leads with its two real inputs', () => {
  it('keeps branch and project context behind an Advanced disclosure, closed by default', async () => {
    const user = userEvent.setup();
    render(<DiagnoseForm onSubmit={() => {}} />);
    expect(screen.getByLabelText(/repository url/i, { selector: 'input' })).toBeInTheDocument();
    expect(screen.getByLabelText(/^build log/i, { selector: 'textarea' })).toBeInTheDocument();
    expect(screen.queryByLabelText(/branch, tag, or commit/i)).toBeNull();
    expect(screen.queryByLabelText(/project context/i)).toBeNull();

    const toggle = screen.getByRole('button', { name: /advanced options/i });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByLabelText(/branch, tag, or commit/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/project context/i)).toBeInTheDocument();
  });

  it('still submits values entered under Advanced, even after it is closed again', async () => {
    const onSubmit = vi.fn();
    const user = userEvent.setup();
    render(<DiagnoseForm onSubmit={onSubmit} />);
    await user.type(screen.getByLabelText(/repository url/i, { selector: 'input' }), 'https://github.com/o/r');
    const toggle = screen.getByRole('button', { name: /advanced options/i });
    await user.click(toggle);
    await user.type(screen.getByLabelText(/branch, tag, or commit/i), 'release-2');
    await user.click(toggle); // collapse
    await user.click(screen.getByRole('button', { name: /^diagnose$/i }));
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ repositoryUrl: 'https://github.com/o/r', gitRef: 'release-2' }));
  });
});

describe('a sample result shows what the product returns', () => {
  afterEach(() => vi.restoreAllMocks());

  it('is produced by the real rule on a sample package.json, so the diff is not mocked up', () => {
    render(<SampleResult />);
    const region = screen.getByRole('complementary', { name: /example result/i });
    expect(within(region).getByText(/No "build" script/)).toBeInTheDocument();
    const diff = within(region).getByLabelText(/unified diff for package\.json/i);
    expect(diff).toHaveTextContent('"build": "next build"');
    expect(within(region).getByLabelText('Check commands')).toHaveTextContent('npm run build'); // a check on the patch, not the fix itself
    expect(within(region).getByText(/Verified by rule/)).toBeInTheDocument();
    expect(within(region).getByText(/example/i)).toBeInTheDocument(); // labeled as an example, never passed off as the user's result
  });

  it('shows next to the form on the home page', () => {
    render(<HomePage />);
    expect(screen.getByRole('complementary', { name: /example result/i })).toBeInTheDocument();
  });

  it('stacks in one constrained column on small screens, so the example cannot push the page wider than the phone', () => {
    const { container } = render(<HomePage />);
    const grid = container.querySelector('main > div.grid');
    expect(grid?.className).toContain('grid-cols-1'); // without it the implicit track grows to fit the diff and overflows
  });
});
