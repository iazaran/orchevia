import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, onTestFinished } from 'vitest';
import { WhatsNew } from './WhatsNew';
import { __setMockBackendForTests } from '../lib/backend';
import { WHATS_NEW, WHATS_NEW_SETTING, showWhatsNew } from '../lib/whats-new';
import { useAppStore } from '../store';
import { version } from '../../package.json';

describe('showWhatsNew', () => {
  it('shows this release once, to people who used an earlier one', () => {
    const current = WHATS_NEW.version + '.0';
    expect(showWhatsNew(current, '0.6.0', false)).toBe(true);
    expect(showWhatsNew(current, null, true)).toBe(true);
    // A first start has the setup instead.
    expect(showWhatsNew(current, null, false)).toBe(false);
    expect(showWhatsNew(current, current, true)).toBe(false);
    // A patch shows them to people who skipped the release before it, not again.
    const patch = WHATS_NEW.version + '.1';
    expect(showWhatsNew(patch, '1.0.2', true)).toBe(true);
    expect(showWhatsNew(patch, current, true)).toBe(false);
    // A release without its own notes shows nothing rather than old news.
    expect(showWhatsNew('9.9.9', '0.6.0', true)).toBe(false);
  });

  it('describes this release', () => {
    expect(version.startsWith(WHATS_NEW.version + '.')).toBe(true);
  });
});

describe('WhatsNew', () => {
  it('opens what an item talks about and stays closed once closed', async () => {
    const backend = __setMockBackendForTests();
    await backend.setSetting(WHATS_NEW_SETTING, '0.6.0');
    useAppStore.setState({ view: 'home' });
    const user = userEvent.setup();
    const { unmount } = render(<WhatsNew />);
    expect(
      await screen.findByRole('heading', {
        name: `New in Orchevia ${WHATS_NEW.version}`,
      }),
    ).toBeInTheDocument();
    const action = WHATS_NEW.items
      .map((item) => item.action)
      .find((it) => it !== undefined && 'view' in it);
    if (action === undefined || !('view' in action)) throw new Error('no page');
    // Several items may lead to the same page.
    const [open] = screen.getAllByRole('button', { name: action.label });
    if (open === undefined) throw new Error('no button');
    useAppStore.setState({ view: 'inbox' });
    await user.click(open);
    expect(useAppStore.getState().view).toBe(action.view);
    await user.click(screen.getByRole('button', { name: "Close what's new" }));
    expect(screen.queryByRole('heading', { name: /New in Orchevia/ })).toBeNull();
    await waitFor(async () => {
      expect(await backend.getSetting(WHATS_NEW_SETTING)).toBe(version);
    });
    unmount();
    render(<WhatsNew />);
    await waitFor(() => {
      expect(screen.queryByRole('heading', { name: /New in Orchevia/ })).toBeNull();
    });
  });

  it('opens the window that builds a workflow', async () => {
    const backend = __setMockBackendForTests();
    await backend.setSetting(WHATS_NEW_SETTING, '0.6.0');
    useAppStore.setState({ view: 'home', pendingIntent: null });
    render(<WhatsNew />);
    await userEvent.click(await screen.findByRole('button', { name: 'Build with AI' }));
    expect(useAppStore.getState()).toMatchObject({
      view: 'workflows',
      pendingIntent: { kind: 'generate', goal: '' },
    });
  });

  it('opens the example and the field that it talks about', async () => {
    // Not every version has an item about the example.
    const items = WHATS_NEW.items;
    WHATS_NEW.items = [
      ...items,
      {
        id: 'an-example',
        icon: 'play',
        title: 'An example',
        text: 'Made-up invoices.',
        action: { label: 'Try an example', here: 'example' },
      },
    ];
    onTestFinished(() => {
      WHATS_NEW.items = items;
    });
    const backend = __setMockBackendForTests();
    await backend.setSetting(WHATS_NEW_SETTING, '0.6.0');
    useAppStore.setState({ view: 'home' });
    const user = userEvent.setup();
    render(
      <>
        <textarea id="home-goal" aria-label="Task" />
        <WhatsNew />
      </>,
    );
    await user.click(await screen.findByRole('button', { name: 'Go to the field' }));
    expect(screen.getByRole('textbox', { name: 'Task' })).toHaveFocus();
    await user.click(screen.getByRole('button', { name: 'Try an example' }));
    expect(
      await screen.findByRole('dialog', { name: 'Example with made-up invoices' }),
    ).toBeVisible();
  });

  it('stays out of the way on a first start', async () => {
    __setMockBackendForTests();
    useAppStore.setState({ runs: [] });
    const { container } = render(<WhatsNew />);
    await waitFor(() => {
      expect(container).toBeEmptyDOMElement();
    });
  });
});
