import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { __setMockBackendForTests } from '../lib/backend';
import {
  IMPORTANT_CHANGES,
  IMPORTANT_CHANGES_LOCAL,
  IMPORTANT_CHANGES_SETTING,
  readSeenChanges,
  type ImportantChange,
} from '../lib/important-changes';
import { setWordsForTests } from '../lib/language';
import { completeOnboarding } from '../lib/onboarding';
import { version } from '../../package.json';
import { ImportantChangeBar } from './ImportantChange';

const OLD: ImportantChange = {
  id: 'old-one',
  version: '1.0.0',
  text: 'The list of runs moved.',
};
const NEW: ImportantChange = {
  id: 'new-one',
  version: '999.0.0',
  text: 'Reports open in a window of their own.',
  link: 'https://github.com/iazaran/orchevia/blob/main/docs/execution.md',
};

let backend: ReturnType<typeof __setMockBackendForTests>;
beforeEach(() => {
  localStorage.clear();
  backend = __setMockBackendForTests();
});
afterEach(() => {
  setWordsForTests('en', null);
  vi.restoreAllMocks();
});
const saved = async (): Promise<ReturnType<typeof readSeenChanges>> =>
  readSeenChanges(await backend.getSetting(IMPORTANT_CHANGES_SETTING));
/** The bar after a start of the app, once it knows what to show. */
async function started(changes?: readonly ImportantChange[]): Promise<() => void> {
  const look = vi.spyOn(backend, 'getSetting');
  const { unmount } = render(
    <ImportantChangeBar {...(changes !== undefined && { changes })} />,
  );
  await waitFor(() => expect(look).toHaveBeenCalledWith(IMPORTANT_CHANGES_SETTING));
  await new Promise((resolve) => setTimeout(resolve, 20));
  look.mockRestore();
  return unmount;
}
const close = (): HTMLElement =>
  screen.getByRole('button', { name: 'Close this message' });

it('shows nothing while the list is empty', async () => {
  await completeOnboarding();
  await started([]);
  expect(screen.queryByRole('status')).toBeNull();
});

it('goes through the list of the app, whatever it holds', async () => {
  await completeOnboarding();
  const user = userEvent.setup();
  await started();
  for (const { text } of IMPORTANT_CHANGES) {
    expect(screen.getByRole('status')).toHaveTextContent(text);
    await user.click(close());
  }
  expect(screen.queryByRole('status')).toBeNull();
});

it('tells who used Orchevia before, and stays closed after a restart', async () => {
  await completeOnboarding('later');
  const user = userEvent.setup();
  let stop = await started([NEW, OLD]);
  expect(screen.getByRole('status')).toHaveTextContent(NEW.text);
  expect(screen.getByRole('link', { name: 'Read the guide' })).toHaveAttribute(
    'href',
    NEW.link,
  );
  await user.click(close());
  // The next one that is still open comes after it.
  expect(screen.getByRole('status')).toHaveTextContent(OLD.text);
  expect(screen.queryByRole('link')).toBeNull();
  await user.click(close());
  expect(screen.queryByRole('status')).toBeNull();
  await waitFor(async () =>
    expect(await saved()).toEqual({ since: '', closed: ['new-one', 'old-one'] }),
  );
  stop();
  stop = await started([NEW, OLD]);
  expect(screen.queryByRole('status')).toBeNull();
  stop();
  const later = { id: 'later', version: '999.1.0', text: 'Something else moved.' };
  await started([later, NEW, OLD]);
  expect(screen.getByRole('status')).toHaveTextContent(later.text);
});

it('counts somebody with runs as an earlier user too', async () => {
  vi.spyOn(backend, 'listRuns').mockResolvedValue([
    { id: 'r', workflowId: 'w', status: 'succeeded', startedAt: '2026-01-01' },
  ]);
  await started([OLD]);
  expect(screen.getByRole('status')).toHaveTextContent(OLD.text);
});

it('tells a new person nothing old, also when they have runs the next day', async () => {
  let stop = await started([OLD]);
  expect(screen.queryByRole('status')).toBeNull();
  expect(await saved()).toEqual({ since: version, closed: [] });
  stop();
  await completeOnboarding();
  stop = await started([OLD]);
  expect(screen.queryByRole('status')).toBeNull();
  stop();
  await started([NEW, OLD]);
  expect(screen.getByRole('status')).toHaveTextContent(NEW.text);
});

it('remembers it in the browser when the computer does not take it', async () => {
  await completeOnboarding();
  // A browser that may only look, and a computer with an older version.
  vi.spyOn(backend, 'setSetting').mockRejectedValue('This browser may only look.');
  const user = userEvent.setup();
  const stop = await started([NEW]);
  await user.click(close());
  await waitFor(() =>
    expect(readSeenChanges(localStorage.getItem(IMPORTANT_CHANGES_LOCAL))).toEqual({
      since: '',
      closed: ['new-one'],
    }),
  );
  stop();
  const read = backend.getSetting.bind(backend);
  vi.spyOn(backend, 'getSetting').mockImplementation((key) =>
    key === IMPORTANT_CHANGES_SETTING
      ? Promise.reject(new Error(`Setting '${key}' is not user-configurable.`))
      : read(key),
  );
  await started([NEW]);
  expect(screen.queryByRole('status')).toBeNull();
});

it('keeps what another window closed meanwhile', async () => {
  await completeOnboarding();
  const user = userEvent.setup();
  await started([NEW]);
  await backend.setSetting(
    IMPORTANT_CHANGES_SETTING,
    JSON.stringify({ since: '', closed: ['old-one'] }),
  );
  await user.click(close());
  await waitFor(async () =>
    expect((await saved())?.closed).toEqual(['old-one', 'new-one']),
  );
});

it('says and saves nothing when the computer does not answer', async () => {
  vi.spyOn(backend, 'getSetting').mockRejectedValue('Offline');
  const save = vi.spyOn(backend, 'setSetting');
  render(<ImportantChangeBar changes={[NEW]} />);
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(screen.queryByRole('status')).toBeNull();
  expect(save).not.toHaveBeenCalled();
  expect(localStorage.getItem(IMPORTANT_CHANGES_LOCAL)).toBeNull();
});

it.each(['fr', 'nl', 'de', 'es'] as const)('speaks the language %s', async (language) => {
  await completeOnboarding();
  setWordsForTests(language, { [NEW.text]: `Reports (${language})` });
  await started([NEW]);
  expect(screen.getByRole('status')).toHaveTextContent(`Reports (${language})`);
});
