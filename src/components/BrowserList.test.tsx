import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import * as backend from '../lib/backend';
import type { BrowserMember } from '../lib/connected';
import { BrowserList } from './BrowserList';
import { ConfirmHost } from './ConfirmDialog';

afterEach(() => {
  vi.restoreAllMocks();
});

function browser(more: Partial<BrowserMember>): BrowserMember {
  return {
    id: 'phone1234567890',
    kind: 'mobile',
    name: 'Safari on iPhone',
    created: Date.now(),
    paired: false,
    level: null,
    code: '0123456789abcdef',
    ...more,
  };
}
function show(browsers: BrowserMember[]): {
  act: ReturnType<typeof vi.fn>;
  user: ReturnType<typeof userEvent.setup>;
  look: (browsers: BrowserMember[]) => void;
} {
  const act = vi.fn(() => Promise.resolve());
  const page = (now: BrowserMember[]): React.JSX.Element => (
    <>
      <BrowserList
        members={{ accepting: true, browsers: now }}
        grant="epoch"
        busy={false}
        act={act}
      />
      <ConfirmHost />
    </>
  );
  const { rerender } = render(page(browsers));
  return { act, user: userEvent.setup(), look: (now) => rerender(page(now)) };
}

it('lets a new browser in only after its code was compared', async () => {
  const { act, user } = show([browser({})]);
  const asking = screen.getByRole('region', { name: /Waiting for your approval \(1\)/ });
  expect(within(asking).getByText('Safari on iPhone')).toBeVisible();
  expect(within(asking).getByText('0123 4567 89ab cdef')).toBeVisible();
  expect(screen.getByText('Approved browsers (0)')).toBeVisible();
  // Nobody gets everything by accident.
  expect(within(asking).getByRole('radio', { name: /Run and approve/ })).toBeChecked();
  await user.click(within(asking).getByRole('radio', { name: /View only/ }));
  await user.click(within(asking).getByRole('button', { name: /codes match, approve/ }));
  expect(act).toHaveBeenCalledWith({
    type: 'allowBrowser',
    grant: 'epoch',
    id: 'phone1234567890',
    level: 'view',
    code: '0123456789abcdef',
  });
  await user.click(within(asking).getByRole('button', { name: 'Decline' }));
  expect(act).toHaveBeenLastCalledWith({
    type: 'revokeBrowser',
    grant: 'epoch',
    id: 'phone1234567890',
  });
});

it('asks before it gives full control, not before it takes it away', async () => {
  const { act, user } = show([
    browser({ level: 'operate' }),
    browser({ id: 'laptop123456789', kind: 'desktop', name: null, level: 'full' }),
  ]);
  expect(screen.queryByText(/Waiting for your approval/)).toBeNull();
  const phone = screen.getByRole('combobox', { name: 'What Safari on iPhone may do' });
  await user.selectOptions(phone, 'Full control');
  expect(act).not.toHaveBeenCalled();
  await user.click(await screen.findByRole('button', { name: 'Cancel' }));
  expect(act).not.toHaveBeenCalled();
  await user.selectOptions(phone, 'Full control');
  await user.click(await screen.findByRole('button', { name: 'Give full control' }));
  expect(act).toHaveBeenLastCalledWith(expect.objectContaining({ level: 'full' }));
  await user.selectOptions(
    screen.getByRole('combobox', { name: 'What Computer may do' }),
    'View only',
  );
  expect(act).toHaveBeenLastCalledWith(
    expect.objectContaining({ id: 'laptop123456789', level: 'view' }),
  );
});

it('shows what browsers did in plain words', async () => {
  const list = vi.spyOn(backend.getBackend(), 'listBrowserActivity').mockResolvedValue([
    {
      id: 2,
      at: Date.now(),
      browser: 'phone1234567890',
      name: 'Safari on iPhone (phone1234567)',
      action: 'run_workflow',
      detail: 'Release',
      ok: false,
    },
    {
      id: 1,
      at: Date.now(),
      browser: 'gone',
      name: 'mobile (gone)',
      action: 'access.approved',
      detail: 'View only',
      ok: true,
    },
  ]);
  const phone = browser({ level: 'operate' });
  const { user, look } = show([phone]);
  expect(list).not.toHaveBeenCalled();
  await user.click(screen.getByText('What browsers did here'));
  expect(await screen.findByText('Started a run')).toBeVisible();
  expect(screen.getByText(/Release/)).toHaveTextContent('Did not work');
  expect(screen.getByText('Was approved')).toBeVisible();
  expect(list).toHaveBeenCalledWith(null, 100);
  // The workspace is looked at every few seconds. This is read again when a
  // browser was here, and not each time.
  look([{ ...phone }]);
  expect(list).toHaveBeenCalledTimes(1);
  look([{ ...phone, seen: 5 }]);
  await vi.waitFor(() => expect(list).toHaveBeenCalledTimes(2));
});

it('drops an old error once the list of what browsers did is there', async () => {
  const list = vi
    .spyOn(backend.getBackend(), 'listBrowserActivity')
    .mockRejectedValueOnce(new Error('The database is busy.'))
    .mockResolvedValue([]);
  const { user } = show([
    browser({ level: 'operate' }),
    browser({ id: 'laptop', kind: 'desktop', name: 'Firefox', level: 'view' }),
  ]);
  await user.click(screen.getByText('What browsers did here'));
  expect(await screen.findByText('The database is busy.')).toBeVisible();
  await user.selectOptions(
    screen.getByRole('combobox', { name: 'Show the activity of' }),
    'laptop',
  );
  await vi.waitFor(() => {
    expect(screen.queryByText('The database is busy.')).toBeNull();
  });
  expect(list).toHaveBeenCalledTimes(2);
});

it('never shows the activity of one browser under the name of another', async () => {
  const entry = {
    id: 1,
    at: Date.now(),
    browser: 'phone1234567890',
    name: 'Safari on iPhone',
    action: 'run_workflow',
    detail: 'Release',
    ok: true,
  };
  vi.spyOn(backend.getBackend(), 'listBrowserActivity')
    .mockResolvedValueOnce([entry])
    .mockRejectedValueOnce(new Error('The database is busy.'));
  const { user } = show([
    browser({ level: 'operate' }),
    browser({ id: 'laptop', kind: 'desktop', name: 'Firefox', level: 'view' }),
  ]);
  await user.click(screen.getByText('What browsers did here'));
  expect(await screen.findByText('Started a run')).toBeVisible();
  await user.selectOptions(
    screen.getByRole('combobox', { name: 'Show the activity of' }),
    'laptop',
  );
  expect(await screen.findByText('The database is busy.')).toBeVisible();
  expect(screen.queryByText('Started a run')).toBeNull();
});
