import { beforeEach, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MarkdownText } from './Markdown';
import { isMarkdown, renderMarkdown } from '../lib/markdown';
import { __setMockBackendForTests } from '../lib/backend';
import { webLinkOk } from '../lib/updates';
import { ConfirmHost } from './ConfirmDialog';

// Count parser calls while keeping the real implementations.
vi.mock('../lib/markdown', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/markdown')>();
  return {
    ...actual,
    isMarkdown: vi.fn(actual.isMarkdown),
    renderMarkdown: vi.fn(actual.renderMarkdown),
  };
});

beforeEach(() => {
  vi.mocked(isMarkdown).mockClear();
  vi.mocked(renderMarkdown).mockClear();
});

it('renders report tables, links and numbering and preserves exact raw output', async () => {
  const text =
    '# Review\n\n| PR | Result |\n| --- | --- |\n| [42](https://example.com/pr/42) | `ok` |\n\n1. First\n\n1. Second\n\n<script>alert(1)</script>';
  const { container } = render(<MarkdownText text={text} />);
  expect(screen.getByRole('heading', { name: 'Review' })).toBeInTheDocument();
  expect(screen.getByRole('table')).toBeInTheDocument();
  expect(screen.getByRole('link', { name: '42' })).toHaveAttribute(
    'href',
    'https://example.com/pr/42',
  );
  expect(container.querySelectorAll('ol')).toHaveLength(1);
  expect(container.querySelector('script')).toBeNull();
  await userEvent.setup().click(screen.getByRole('button', { name: 'Show raw text' }));
  expect(container.querySelector('.log-block')?.textContent).toBe(text);
  await userEvent
    .setup()
    .click(screen.getByRole('button', { name: 'Show formatted text' }));
  expect(screen.getByRole('table')).toBeInTheDocument();
});

it('parses unchanged text once across rerenders and Raw/Formatted toggles', async () => {
  const text =
    '# Report\n\n- [safe](https://example.com)\n- [unsafe](javascript:alert(1))';
  const view = render(<MarkdownText text={text} />);
  for (let i = 0; i < 5; i++) view.rerender(<MarkdownText text={text} />);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Show raw text' }));
  expect(view.container.querySelector('.log-block')?.textContent).toBe(text);
  await user.click(screen.getByRole('button', { name: 'Show formatted text' }));
  expect(vi.mocked(renderMarkdown)).toHaveBeenCalledTimes(1);
  expect(vi.mocked(isMarkdown)).toHaveBeenCalledTimes(1);
  // Formatting and link safety are unchanged by memoization.
  expect(screen.getByRole('link', { name: 'safe' })).toHaveAttribute(
    'href',
    'https://example.com',
  );
  expect(screen.queryByRole('link', { name: 'unsafe' })).toBeNull();
  expect(view.container.textContent).toContain('[unsafe](javascript:alert(1))');
});

it('updates when the text changes and keeps collapsed previews without a raw toggle', () => {
  const view = render(<MarkdownText text={'# First'} />);
  expect(screen.getByRole('heading', { name: 'First' })).toBeInTheDocument();
  view.rerender(<MarkdownText text={'# Second <b>x</b>'} />);
  expect(screen.getByRole('heading', { name: /Second/ })).toBeInTheDocument();
  expect(view.container.querySelector('b')).toBeNull();
  expect(vi.mocked(renderMarkdown)).toHaveBeenCalledTimes(2);
  view.rerender(<MarkdownText text={'# Preview\n\n- item\n…'} allowRaw={false} />);
  expect(screen.queryByRole('button', { name: 'Show raw text' })).toBeNull();
  // Plain logs stay preformatted text, unparsed.
  view.rerender(<MarkdownText text={'plain log line'} />);
  expect(view.container.querySelector('.log-block')?.textContent).toBe('plain log line');
  expect(vi.mocked(renderMarkdown)).toHaveBeenCalledTimes(3);
});

it('opens a link in agent text in the browser after showing where it goes', async () => {
  const backend = __setMockBackendForTests();
  const open = vi.spyOn(backend, 'openLink').mockResolvedValue(undefined);
  render(
    <>
      <MarkdownText text={'# Done\n\nOpened [PR 12](https://github.com/o/r/pull/12).'} />
      <ConfirmHost />
    </>,
  );
  fireEvent.click(screen.getByRole('link', { name: 'PR 12' }));
  const dialog = await screen.findByRole('alertdialog', { name: 'Open this link?' });
  expect(dialog).toHaveTextContent('https://github.com/o/r/pull/12');
  fireEvent.click(screen.getByRole('button', { name: 'Open in browser' }));
  await waitFor(() =>
    expect(open).toHaveBeenCalledWith('https://github.com/o/r/pull/12'),
  );
});

it('never opens a link that is not plain web or mail', () => {
  expect(webLinkOk('https://github.com/o/r')).toBe(true);
  expect(webLinkOk('mailto:a@b.c')).toBe(true);
  expect(webLinkOk('HTTPS://Example.com/path')).toBe(true);
  expect(webLinkOk('https://?q=1')).toBe(false);
  for (const bad of [
    'file:///etc/passwd',
    'javascript:alert(1)',
    'https://',
    'https://-oProxy',
    'https://a.com/ b',
    'https://a.com/"x',
  ])
    expect(webLinkOk(bad), bad).toBe(false);
});
