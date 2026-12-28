import { useEffect, useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Notice } from './Notice';
import { Modal } from './Modal';
import { useAppStore } from '../store';
import { ConfirmHost, confirmDialog } from './ConfirmDialog';
import { useUnsaved } from './useUnsaved';

describe('notice banner', () => {
  it('renders variants with dismiss', async () => {
    const user = userEvent.setup();
    const onDismiss = vi.fn();
    const { rerender } = render(
      <Notice inline variant="error" onDismiss={onDismiss}>
        <span>broken</span>
      </Notice>,
    );
    const banner = screen.getByRole('alert');
    expect(banner.className).toContain('notice');
    expect(banner.className).toContain('error');
    expect(banner.className).toContain('has-dismiss');
    await user.click(screen.getByRole('button', { name: 'Dismiss message' }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
    rerender(
      <Notice inline>
        <span>plain</span>
      </Notice>,
    );
    expect(screen.getByRole('status').className).not.toContain('has-dismiss');
    expect(screen.queryByRole('button')).toBeNull();
  });
});

describe('modal shell', () => {
  it('renders above the entire app even when opened inside a scrolling view', () => {
    const { unmount } = render(
      <div className="view" style={{ transform: 'translateY(1px)', overflow: 'auto' }}>
        <Modal label="Editor">
          <input aria-label="Name" />
        </Modal>
      </div>,
    );
    const dialog = screen.getByRole('dialog', { name: 'Editor' });
    expect(dialog.parentElement).toBe(document.body);
    unmount();
    expect(dialog).not.toBeInTheDocument();
  });

  it('keeps keyboard focus inside, closes on Escape, and restores the opener', async () => {
    const user = userEvent.setup();
    const opener = document.createElement('button');
    document.body.append(opener);
    opener.focus();
    const onClose = vi.fn();
    const { unmount } = render(
      <Modal label="Keyboard demo" onClose={onClose}>
        <input aria-label="Name" />
        <button>Save</button>
      </Modal>,
    );
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole('button', { name: 'Save' })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole('button', { name: 'Close' })).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(1);
    unmount();
    expect(opener).toHaveFocus();
    opener.remove();
  });

  it('tabs past inert fields and restores the opener after a nested confirmation', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(
      <>
        <Modal label="Editor" onClose={onClose}>
          <input aria-label="First field" />
          <div inert>
            <input aria-label="Unavailable" />
          </div>
          <button
            onClick={() =>
              void confirmDialog({ title: 'Apply?', message: 'Review the change.' })
            }
          >
            Save
          </button>
        </Modal>
        <ConfirmHost />
      </>,
    );
    const save = screen.getByRole('button', { name: 'Save' });
    await user.tab();
    expect(save).toHaveFocus();
    await user.click(save);
    // Only the question on top takes the key.
    await user.keyboard('{Escape}');
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(save).toHaveFocus();
    await user.click(save);
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(save).toHaveFocus();
  });

  it('does not dismiss a busy dialog on Escape', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(
      <Modal label="Busy" closeDisabled onClose={onClose}>
        <input />
      </Modal>,
    );
    await user.keyboard('{Escape}');
    expect(onClose).not.toHaveBeenCalled();
  });
  it('closes via ✕ and backdrop independently', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const onBackdrop = vi.fn();
    render(
      <Modal
        label="Demo"
        onClose={onClose}
        onBackdrop={onBackdrop}
        closeLabel="Close demo"
      >
        <span>body</span>
      </Modal>,
    );
    expect(screen.getByRole('dialog', { name: 'Demo' })).toBeDefined();
    await user.click(screen.getByRole('button', { name: 'Close demo' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onBackdrop).not.toHaveBeenCalled();
  });

  it('omits the ✕ when no onClose is given', () => {
    render(
      <Modal label="Forced">
        <span>body</span>
      </Modal>,
    );
    expect(screen.queryByRole('button')).toBeNull();
  });
});

it('allows keyboard access to message dismiss buttons in a modal', async () => {
  const user = userEvent.setup();
  render(
    <>
      <Modal label="Notification access">
        <input aria-label="Name" />
      </Modal>
      <button>Background action</button>
    </>,
  );
  act(() =>
    useAppStore.getState().pushUiNotice({ content: 'Needs setup', variant: 'warn' }),
  );
  expect(screen.getByLabelText('Name')).toHaveFocus();
  await user.tab();
  expect(screen.getByRole('button', { name: 'Dismiss message' })).toHaveFocus();
  await user.tab();
  expect(screen.getByLabelText('Name')).toHaveFocus();
});

describe('dismissing and confirming', () => {
  it('closes on a backdrop click but not when a drag ends outside the card', async () => {
    const user = userEvent.setup();
    const onBackdrop = vi.fn();
    render(
      <Modal label="Editor" onBackdrop={onBackdrop}>
        <input aria-label="Name" defaultValue="Nightly checks" />
      </Modal>,
    );
    const backdrop = screen.getByRole('dialog', { name: 'Editor' });
    // Select text in the field and let go outside the card.
    await user.pointer([
      { keys: '[MouseLeft>]', target: screen.getByLabelText('Name') },
      { target: backdrop },
      { keys: '[/MouseLeft]' },
    ]);
    expect(onBackdrop).not.toHaveBeenCalled();
    await user.click(backdrop);
    expect(onBackdrop).toHaveBeenCalledTimes(1);
  });

  it('returns focus to the button that asked for a confirmation', async () => {
    const user = userEvent.setup();
    render(
      <>
        <button
          onClick={() => void confirmDialog({ title: 'Delete it?', message: 'Sure?' })}
        >
          Delete
        </button>
        <ConfirmHost />
      </>,
    );
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    expect(screen.getByRole('alertdialog')).toContainElement(
      document.activeElement instanceof HTMLElement ? document.activeElement : null,
    );
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('button', { name: 'Delete' })).toHaveFocus();
  });

  it('handles a confirmation from the first effect of the opening view', async () => {
    const user = userEvent.setup();
    const answer = vi.fn();
    function OpeningView(): null {
      useEffect(() => {
        void confirmDialog({ title: 'Apply changes?', message: 'Review first.' }).then(
          answer,
        );
      }, []);
      return null;
    }
    render(
      <>
        <OpeningView />
        <ConfirmHost />
      </>,
    );
    expect(screen.getByRole('alertdialog', { name: 'Apply changes?' })).toBeVisible();
    expect(answer).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Confirm' }));
    expect(answer).toHaveBeenCalledExactlyOnceWith(true);
  });

  it('cancels an open confirmation that a newer one replaces', async () => {
    render(<ConfirmHost />);
    let first: Promise<boolean> = Promise.resolve(true);
    act(() => {
      first = confirmDialog({ title: 'First?', message: '' });
      void confirmDialog({ title: 'Second?', message: '' });
    });
    await expect(first).resolves.toBe(false);
    expect(screen.getByRole('alertdialog', { name: 'Second?' })).toBeInTheDocument();
  });
});

it('tabs to a closed section’s summary and skips the fields hidden inside it', async () => {
  const user = userEvent.setup();
  render(
    <Modal label="Start run" onClose={() => {}}>
      <input aria-label="First" />
      <details>
        <summary>Limits</summary>
        <input aria-label="Hidden" />
      </details>
      <button>Start run</button>
    </Modal>,
  );
  expect(screen.getByLabelText('First')).toHaveFocus();
  await user.tab();
  expect(screen.getByText('Limits')).toHaveFocus();
  await user.tab();
  expect(screen.getByRole('button', { name: 'Start run' })).toHaveFocus();
  (screen.getByText('Limits').parentElement as HTMLDetailsElement).open = true;
  await user.tab({ shift: true });
  expect(screen.getByLabelText('Hidden')).toHaveFocus();
});

it('begins at the top when its first field is further down', async () => {
  const box = (top: number, bottom: number): (() => DOMRect) => {
    return () => ({ top, bottom }) as DOMRect;
  };
  const where = vi
    .spyOn(Element.prototype, 'getBoundingClientRect')
    .mockImplementation(function (this: Element) {
      return this.tagName === 'INPUT' ? box(600, 640)() : box(0, 400)();
    });
  render(
    <Modal label="Use it" onClose={() => {}}>
      <div style={{ overflowY: 'auto' }}>
        <p>What it does</p>
        <input aria-label="Name" />
      </div>
    </Modal>,
  );
  expect(screen.getByLabelText('Name')).not.toHaveFocus();
  expect(screen.getByRole('dialog', { name: 'Use it' })).toContainElement(
    document.activeElement as HTMLElement,
  );
  await userEvent.setup().tab();
  expect(screen.getByRole('button', { name: /Close/ })).toHaveFocus();
  where.mockRestore();
});

describe('a form in a window', () => {
  function NameForm({ onCancel }: { onCancel: () => void }): React.JSX.Element {
    const [name, setName] = useState('');
    useUnsaved(name !== '');
    return (
      <>
        <input aria-label="Name" value={name} onChange={(e) => setName(e.target.value)} />
        <button onClick={onCancel}>Cancel</button>
      </>
    );
  }
  const open = (): { closed: ReturnType<typeof vi.fn>; backdrop: () => HTMLElement } => {
    const closed = vi.fn();
    render(
      <>
        <Modal label="Form" onClose={closed} onBackdrop={closed}>
          <NameForm onCancel={closed} />
        </Modal>
        <ConfirmHost />
      </>,
    );
    return { closed, backdrop: () => screen.getByRole('dialog', { name: 'Form' }) };
  };

  it('closes at once while nothing was changed', async () => {
    const user = userEvent.setup();
    const { closed, backdrop } = open();
    await user.click(backdrop());
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: 'Close' }));
    expect(closed).toHaveBeenCalledTimes(3);
  });

  it('asks before a click outside, Escape or the corner button loses the text', async () => {
    const user = userEvent.setup();
    const { closed, backdrop } = open();
    await user.type(screen.getByLabelText('Name'), 'Weekly report');
    for (const leave of [
      () => user.click(backdrop()),
      () => user.keyboard('{Escape}'),
      () => user.click(screen.getByRole('button', { name: 'Close' })),
    ]) {
      await leave();
      expect(
        await screen.findByRole('alertdialog', { name: 'Leave this form?' }),
      ).toBeVisible();
      await user.click(screen.getByRole('button', { name: 'Stay' }));
    }
    expect(closed).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Name')).toHaveValue('Weekly report');

    await user.click(backdrop());
    await user.click(await screen.findByRole('button', { name: 'Leave' }));
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it('does not ask at the own Cancel button', async () => {
    const user = userEvent.setup();
    const { closed } = open();
    await user.type(screen.getByLabelText('Name'), 'Weekly report');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(closed).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });
});
