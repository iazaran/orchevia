import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { __setMockBackendForTests, type Backend } from '../lib/backend';
import type { WebsiteExportInfo } from '../lib/web-export';
import { createEmptyWorkflow, type NodeConfig } from '../lib/workflow';
import { useAppStore } from '../store';
import { ConfirmHost } from './ConfirmDialog';
import { WebStepEditor } from './PlainStepEditors';
import { WebsitesView } from './WebsitesView';

let backend: Backend;
beforeEach(() => {
  localStorage.clear();
  backend = __setMockBackendForTests();
  useAppStore.setState({ workflows: [], view: 'websites' });
});

const press = (user: UserEvent, name: string | RegExp): Promise<void> =>
  screen.findByRole('button', { name }).then((button) => user.click(button));

/** What a person does in the dialog, from the address to Save. */
async function show(user: UserEvent, address: string, name: string): Promise<void> {
  await user.type(await screen.findByLabelText('Address of the website'), address);
  await press(user, 'Open the website');
  await press(user, 'Start showing');
  await screen.findByText('Choose “Open” in “Status”');
  await press(user, 'This is the list');
  const field = await screen.findByLabelText('Name');
  await user.clear(field);
  await user.type(field, name);
}

/** One that is saved already. */
async function saved(address: string, name: string): Promise<WebsiteExportInfo> {
  await backend.startWebsiteShowing(address, null, false);
  await backend.websiteShowingAction('begin');
  await backend.websiteShowingAction('list');
  const preview = (await backend.websiteShowing())?.showing.preview;
  return backend.saveWebsiteExport({
    name,
    columns: preview?.columns ?? [],
    maxPages: 5,
    maxRows: 1000,
    dropped: [],
  });
}

describe('Settings, Websites', () => {
  it('shows a list, saves the chosen columns and reads it', async () => {
    const user = userEvent.setup();
    render(<WebsitesView />);
    await screen.findByText(/No websites yet/);
    await press(user, 'Show a list');
    await show(user, 'shop.example.com', 'Open orders');

    // The one without a name and without a value is not ticked.
    expect(
      screen.getByRole('checkbox', { name: /Column 5, without a name/ }),
    ).not.toBeChecked();
    await user.click(screen.getByLabelText(/^Customer/));
    const price = screen.getByLabelText('Name in the result for Amount');
    await user.clear(price);
    await press(user, 'Save');
    expect(await screen.findByText('Name each column you want.')).toBeVisible();
    await user.type(price, 'Price');
    // The first address, and what was left out of it.
    await user.click(screen.getByText('What Orchevia will do each time'));
    expect(screen.getByText(/looks like a sign-in: sid/)).toBeVisible();
    await press(user, 'Save');

    await screen.findByText(/Open orders is saved/);
    expect(screen.getByText('shop.example.com · Order, Date, Price')).toBeVisible();
    await press(user, 'Read Open orders now');
    const dialog = await screen.findByRole('dialog', { name: 'Open orders' });
    expect(within(dialog).getByText('23 rows from 3 pages.')).toBeVisible();
    expect(within(dialog).queryByText('Ada Moss')).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: /Save as a table/ }));
    expect(await within(dialog).findByText(/^Saved as/)).toBeVisible();
  });

  it('keeps what was typed while the person shows the next page', async () => {
    const user = userEvent.setup();
    render(<WebsitesView />);
    await press(user, 'Show a list');
    await show(user, 'shop.example.com', 'Mine');
    await press(user, 'Read only this page');
    await screen.findByText(/reads this page only: 10 rows/);
    expect(screen.queryByLabelText('Pages at most')).toBeNull();
    expect(screen.getByRole('button', { name: 'Go to the website' })).toBeEnabled();
    await press(user, 'Show the next page');
    await screen.findByText(/presses “Next”/);
    expect(screen.getByLabelText('Name')).toHaveValue('Mine');
  });

  it('asks before another website opens', async () => {
    const user = userEvent.setup();
    const act = vi.spyOn(backend, 'websiteShowingAction');
    render(<WebsitesView />);
    await press(user, 'Show a list');
    await user.type(
      await screen.findByLabelText('Address of the website'),
      'sso.example.com',
    );
    await press(user, 'Open the website');
    expect(await screen.findByText('login.example.org')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Start showing' })).toBeNull();
    // The website may be behind this window.
    await press(user, 'Go to the website');
    expect(act).toHaveBeenLastCalledWith('front');
    await press(user, 'Open it');
    await screen.findByRole('button', { name: 'Start showing' });
    expect(act).toHaveBeenCalledWith({ allow: 'https://login.example.org' });
  });

  const open = async (
    user: ReturnType<typeof userEvent.setup>,
    address: string,
  ): Promise<void> => {
    render(<WebsitesView />);
    await press(user, 'Show a list');
    await user.type(await screen.findByLabelText('Address of the website'), address);
    await press(user, 'Open the website');
  };

  it('tells why it ends when the only way was refused', async () => {
    const user = userEvent.setup();
    await open(user, 'sso.example.com');
    await press(user, 'Do not open it');
    expect(
      await screen.findByText(/leads to login.example.org at once/),
    ).toBeInTheDocument();
    // The address is still there, to try it once more.
    expect(screen.getByLabelText('Address of the website')).toHaveValue(
      'sso.example.com',
    );
  });

  it('does not call a robot check a page to sign in', async () => {
    const user = userEvent.setup();
    await open(user, 'robot.example.com');
    const question = await screen.findByText(/check that you are not a robot/);
    expect(question).toHaveTextContent('challenges.cloudflare.com');
    expect(question).not.toHaveTextContent('sign in');
    await press(user, 'Leave it out');
    // It can still be shown.
    await press(user, 'Show this part');
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Show this part' })).toBeNull(),
    );
  });

  it('says what it means when the check never ends, or the window is refused', async () => {
    const user = userEvent.setup();
    await open(user, 'robot.example.com');
    await press(user, 'Show the check');
    expect(await screen.findByText(/If the check never ends/)).toBeVisible();
    await press(user, 'Cancel');
    await press(user, 'Show a list');
    await user.type(
      await screen.findByLabelText('Address of the website'),
      'refuses.example.com',
    );
    await press(user, 'Open the website');
    expect(
      await screen.findByText(/says that it does not work in this window/),
    ).toBeVisible();
    expect(screen.getByRole('button', { name: 'Start showing' })).toBeEnabled();
  });

  it('says when the website wants a sign-in, and signs in again', async () => {
    const user = userEvent.setup();
    await saved('signed-out.example.com', 'Invoices');
    render(<WebsitesView />);
    await press(user, 'Read Invoices now');
    await screen.findByText(/^Invoices: The website asks you to sign in again/);
    expect(screen.getByText(/^Stopped/)).toBeVisible();
    await press(user, 'Sign in again for Invoices');
    await press(user, 'Open the website');
    await press(user, 'I am signed in');
    expect(await screen.findByText(/You are signed in to signed-out/)).toBeVisible();
  });

  it('renames one, and says which workflows a deleted one stops', async () => {
    const user = userEvent.setup();
    const { id } = await saved('shop.example.com', 'Orders');
    const definition = {
      ...createEmptyWorkflow('Morning'),
      nodes: [
        {
          id: 'read',
          type: 'http' as const,
          position: { x: 0, y: 0 },
          config: { website: { exportId: id, name: 'Orders' } },
        },
      ],
    };
    useAppStore.setState({
      workflows: [{ id: 'w', name: 'Morning', definition } as never],
    });
    render(
      <>
        <WebsitesView />
        <ConfirmHost />
      </>,
    );
    expect(await screen.findByText('Used by Morning')).toBeVisible();
    await press(user, 'More for Orders');
    await user.click(screen.getByRole('menuitem', { name: 'Rename' }));
    const name = await screen.findByLabelText('Name');
    await user.clear(name);
    await user.type(name, 'Sales{Enter}');
    await screen.findByText('Sales');
    await press(user, 'More for Sales');
    await user.click(screen.getByRole('menuitem', { name: 'Delete' }));
    expect(await screen.findByText(/stop working until.*Morning/)).toBeVisible();
    await press(user, 'Delete');
    await screen.findByText(/No websites yet/);
  });
});

describe('the step', () => {
  function open(config: NodeConfig): { now: NodeConfig } {
    const stored = { now: config };
    function Host(): React.JSX.Element {
      const [value, setValue] = useState(config);
      const node = {
        id: 'n',
        type: 'http' as const,
        position: { x: 0, y: 0 },
        config: value,
      };
      return (
        <WebStepEditor
          workflow={{ ...createEmptyWorkflow('A'), id: 'a', nodes: [node] }}
          node={node}
          onChange={(next) => {
            stored.now = next;
            setValue(next);
          }}
        />
      );
    }
    render(<Host />);
    return stored;
  }

  it('changes between an address and a website without losing either', async () => {
    const user = userEvent.setup();
    const { id } = await saved('shop.example.com', 'Orders');
    const stored = open({ http: { url: 'https://a.example' }, timeoutSecs: 60 });
    await user.click(screen.getByRole('radio', { name: 'Read a list I showed' }));
    expect(stored.now).toEqual({ website: { exportId: '', name: '' }, timeoutSecs: 60 });
    await waitFor(() => expect(screen.getAllByRole('option').length).toBeGreaterThan(3));
    await user.selectOptions(screen.getByLabelText('Which list'), id);
    await user.selectOptions(screen.getByLabelText('What the next steps get'), 'json');
    const chosen = { exportId: id, name: 'Orders', shape: 'json' };
    expect(stored.now.website).toEqual(chosen);
    await user.click(screen.getByRole('radio', { name: 'Read' }));
    expect(stored.now).toEqual({ http: { url: 'https://a.example' }, timeoutSecs: 60 });
    await user.click(screen.getByRole('radio', { name: 'Read a list I showed' }));
    expect(stored.now.website).toEqual(chosen);
    await press(user, 'Try it now');
    expect(await screen.findByText('23 rows from 3 pages.')).toBeVisible();
  });

  it('chooses a list that is shown from the step', async () => {
    const user = userEvent.setup();
    const stored = open({ website: { exportId: '', name: '' } });
    await press(user, 'Show a new list');
    await show(user, 'shop.example.com', 'Orders');
    await press(user, 'Save');
    await waitFor(() => expect(stored.now.website?.name).toBe('Orders'));
  });

  it('says that a list is not on this computer', async () => {
    open({ website: { exportId: 'gone', name: 'Invoices' } });
    expect(
      await screen.findByText(/“Invoices” is not saved on this computer/),
    ).toBeVisible();
  });
});
