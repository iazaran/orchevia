import { act, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { App } from '../App';
import { __setMockBackendForTests } from '../lib/backend';
import { completeOnboarding } from '../lib/onboarding';
import { PAGE_HELP } from '../lib/page-help';
import { PHONE } from '../lib/use-media';
import { useAppStore, type View } from '../store';

/** Parts that are there only after a person did something, such as the ideas of a reading. */
const LATER = ['advisor-result'];

const pristine = useAppStore.getState();

beforeEach(async () => {
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    },
  );
  localStorage.clear();
  useAppStore.setState(pristine, true);
  const backend = __setMockBackendForTests();
  await completeOnboarding();
  backend.messageArrives({
    app: 'telegram',
    account: 'Shop',
    name: 'Anna',
    text: 'Hello',
  });
});

const pages = (Object.keys(PAGE_HELP) as View[]).filter((view) =>
  PAGE_HELP[view].ways.some(({ point }) => point !== undefined),
);

it.each(
  pages.flatMap((view) => [
    { view, on: 'a computer' },
    { view, on: 'a phone' },
  ]),
)(
  'shows what the help of $view talks about, on $on',
  async ({ view, on }) => {
    vi.stubGlobal('matchMedia', (query: string) =>
      Object.assign(new EventTarget(), { matches: on === 'a phone' && query === PHONE }),
    );
    render(<App />);
    act(() => useAppStore.getState().setView(view));
    const wanted = PAGE_HELP[view].ways.flatMap(({ want, point }) =>
      point === undefined || LATER.includes(point) ? [] : [{ want, point }],
    );
    const place = (point: string): Element | null =>
      document.querySelector(`[data-help~="${point}"], [id="${point}"]`);
    await waitFor(
      () => expect(wanted.filter(({ point }) => place(point) === null)).toEqual([]),
      { timeout: 8000 },
    );
    act(() => useAppStore.getState().setHelpOpen(true));
    const help = await screen.findByRole('dialog', { name: /^Help: / });
    for (const { want } of wanted)
      expect(
        within(help).getByRole('button', { name: `Show me: ${want}` }),
      ).toBeVisible();
  },
  20_000,
);
