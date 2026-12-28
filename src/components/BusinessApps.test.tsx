import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { useEffect, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as backendModule from '../lib/backend';
import {
  businessApp,
  knownAction,
  type AppAction,
  type NewAppConnection,
} from '../lib/business-apps';
import { sampleValues } from '../lib/step-values';
import { createEmptyWorkflow, type NodeConfig, type Workflow } from '../lib/workflow';
import { useAppStore } from '../store';
import { expectNoAxeViolations } from '../test/axe';
import { AppConnect } from './AppConnect';
import { ConfirmHost } from './ConfirmDialog';
import { McpEditor } from './EnvironmentView';
import { AppsView } from './EnvironmentView';
import { KeysView } from './KeysView';
import { WebStepEditor } from './PlainStepEditors';
import { StepPicker } from './StepPicker';

type Mock = ReturnType<typeof backendModule.__setMockBackendForTests>;

let backend: Mock;
let user: UserEvent;
const SOON = { timeout: 3000 };

const connect = async (
  app = 'pennylane',
  name = 'Shop',
  more: Partial<NewAppConnection> = {},
): Promise<void> => {
  await backend.saveAppConnection({
    app,
    name,
    settings: {},
    key: 'made-up-key',
    ...more,
  });
};

/** A workflow whose step does one thing in an app, after a step that lists. */
function withAction(action: AppAction): Workflow {
  const workflow = createEmptyWorkflow('Invoices');
  const [start, end] = workflow.nodes;
  if (start === undefined || end === undefined) throw new Error('fixture');
  const position = { x: 0, y: 0 };
  workflow.nodes = [
    start,
    {
      id: 'find',
      type: 'http',
      label: 'Look',
      position,
      config: {
        appAction: {
          app: 'pennylane',
          action: 'find-customer',
          account: 'Shop',
          fields: { name: 'Janssens' },
        },
      },
    },
    { id: 'make', type: 'http', label: 'Make', position, config: { appAction: action } },
    end,
  ];
  workflow.edges = workflow.nodes.slice(1).map((node, i) => ({
    id: `e${String(i)}`,
    source: workflow.nodes[i]?.id ?? '',
    target: node.id,
  }));
  return workflow;
}

const DRAFT: AppAction = {
  app: 'pennylane',
  action: 'create-invoice-draft',
  account: 'Shop',
  fields: {},
};
const FIND: AppAction = { ...DRAFT, action: 'find-customer' };

const kept: { config: NodeConfig; workflow: Workflow | null } = {
  config: {},
  workflow: null,
};
function Editor({ first }: { first: Workflow }): React.JSX.Element {
  const [workflow, setWorkflow] = useState(first);
  const node = workflow.nodes.find((one) => one.id === 'make');
  if (node === undefined) throw new Error('fixture');
  useEffect(() => {
    Object.assign(kept, { config: node.config, workflow });
  }, [node, workflow]);
  return (
    <>
      <WebStepEditor
        workflow={workflow}
        node={node}
        onChange={(next) =>
          setWorkflow({
            ...workflow,
            nodes: workflow.nodes.map((one) =>
              one.id === 'make' ? { ...one, config: next } : one,
            ),
          })
        }
      />
      <ConfirmHost />
    </>
  );
}
const edit = async (action: AppAction): Promise<HTMLElement> => {
  const { container } = render(<Editor first={withAction(action)} />);
  await screen.findByLabelText(/^(Connection to|Microsoft account)/);
  return container;
};

beforeEach(() => {
  localStorage.clear();
  Element.prototype.scrollIntoView = vi.fn();
  backend = backendModule.__setMockBackendForTests();
  user = userEvent.setup();
  useAppStore.setState({ workflows: [], notifications: [], pendingIntent: null });
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('connecting a business app in the settings', () => {
  const show = (): HTMLElement =>
    render(
      <>
        <AppsView />
        <ConfirmHost />
      </>,
    ).container;

  it('says where the key is, refuses a wrong one and keeps the right one', async () => {
    const container = show();
    const section = await screen.findByRole('region', { name: 'Business apps' });
    await user.click(
      within(section).getByRole('button', { name: 'Connect a business app' }),
    );
    // The apps of Microsoft are connected with the mailbox.
    expect(screen.queryByRole('button', { name: /^Excel/ })).toBeNull();
    await user.click(screen.getByRole('button', { name: /^Pennylane/ }));
    const dialog = within(screen.getByRole('dialog', { name: 'Connect Pennylane' }));
    expect(dialog.getByText('API token: where do I find it?')).toBeVisible();
    expect(dialog.getAllByRole('listitem').length).toBeGreaterThan(2);
    await expectNoAxeViolations(container);

    const connectIt = dialog.getByRole('button', { name: 'Connect' });
    await user.click(connectIt);
    expect(dialog.getByText('Paste the API token.')).toBeVisible();
    const key = dialog.getByLabelText('API token');
    expect(key).toHaveAttribute('type', 'password');
    await user.type(key, 'wrong-key');
    await user.click(connectIt);
    expect(await dialog.findByText(/^Pennylane does not accept this key/)).toBeVisible();
    expect(await backend.listAppConnections()).toEqual([]);

    await user.clear(key);
    await user.type(key, 'made-up-key');
    const name = dialog.getByLabelText('Name of this connection');
    await user.clear(name);
    await user.type(name, 'Shop');
    await user.click(connectIt);
    expect(
      await within(section).findByText(/^Pennylane · Sample Company/, undefined, SOON),
    ).toBeVisible();
    expect(document.body.innerHTML).not.toContain('made-up-key');
    await expectNoAxeViolations(container);
    // The page of the keys lists it by the name of the connection.
    render(<KeysView />);
    expect(await screen.findByText('Used by the connection “Shop”')).toBeVisible();
    expect(document.body.innerHTML).not.toContain('made-up-key');
  });

  it('asks which company when a key opens several', async () => {
    show();
    await connect('moneybird', 'Shop');
    await user.click(
      await screen.findByRole('button', { name: 'Connect a business app' }),
    );
    await user.click(screen.getByRole('button', { name: /^Moneybird/ }));
    const dialog = within(screen.getByRole('dialog', { name: 'Connect Moneybird' }));
    await user.type(
      dialog.getByLabelText(/token|key/i, { selector: '[type=password]' }),
      'made-up',
    );
    await user.click(dialog.getByRole('button', { name: 'Connect' }));
    const which = within(
      await screen.findByRole('dialog', { name: 'Which company in Moneybird?' }, SOON),
    );
    const use = which.getByRole('button', { name: 'Use this company' });
    expect(use).toBeDisabled();
    await user.click(which.getByLabelText('Sample Holding'));
    await user.click(use);
    expect(
      await screen.findByText(/^Moneybird · Sample Holding/, undefined, SOON),
    ).toBeVisible();
    // The other one still waits for an answer.
    expect(
      screen.getByRole('button', { name: 'Choose the company of Shop' }),
    ).toBeVisible();
  });

  it('checks, and removes only after saying which workflows stop', async () => {
    await connect();
    const saved = await backend.saveWorkflow(withAction(DRAFT));
    useAppStore.setState({ workflows: await backend.listWorkflows() });
    show();
    const section = await screen.findByRole('region', { name: 'Business apps' });
    expect(await within(section).findByText(`Used by ${saved.name}`)).toBeVisible();
    await user.click(within(section).getByRole('button', { name: 'Check Shop' }));
    expect(
      await screen.findByText('“Shop” works. It opens Sample Company.', undefined, SOON),
    ).toBeVisible();
    await user.click(within(section).getByRole('button', { name: 'Remove Shop' }));
    const ask = within(await screen.findByRole('alertdialog'));
    expect(ask.getByText(/These stop working .*: Invoices\./)).toBeVisible();
    await user.click(ask.getByRole('button', { name: 'Remove' }));
    await waitFor(async () => expect(await backend.listAppConnections()).toEqual([]));
  });
});

describe('finding an action', () => {
  const open = (): ReturnType<typeof vi.fn> => {
    const onAdd = vi.fn();
    render(
      <StepPicker
        workflow={createEmptyWorkflow('New')}
        start={{}}
        profileId="agent-1"
        onAdd={onAdd}
        onClose={vi.fn()}
      />,
    );
    return onAdd;
  };

  it('adds it by words, with the connection that is there', async () => {
    await connect();
    const onAdd = open();
    const what = screen.getByLabelText('What should happen?');
    await user.type(what, 'draft invoice');
    const tiles = await screen.findAllByRole('button', {
      name: /^Create a draft invoice in/,
    });
    // A connected app comes before the others.
    await waitFor(() =>
      expect(
        screen.getAllByRole('button', { name: /^Create a draft invoice in/ })[0],
      ).toHaveAccessibleName(/Pennylane/),
    );
    expect(tiles.length).toBeGreaterThan(3);
    await user.click(
      screen.getByRole('button', { name: /^Create a draft invoice in Pennylane/ }),
    );
    expect(onAdd).toHaveBeenCalledWith(
      {
        kind: 'http',
        label: 'Create a draft invoice in Pennylane',
        config: { appAction: DRAFT },
      },
      expect.anything(),
    );
  });

  it('takes the action of an app with Enter when nothing else fits as well', async () => {
    const onAdd = open();
    await user.type(
      screen.getByLabelText('What should happen?'),
      'add appointment calendar{Enter}',
    );
    expect(onAdd).toHaveBeenCalledWith(
      expect.objectContaining({
        config: {
          appAction: { app: 'calendar', action: 'add-event', account: '', fields: {} },
        },
      }),
      expect.anything(),
    );
  });

  it('shows few at first, and all when asked', async () => {
    open();
    await user.type(screen.getByLabelText('What should happen?'), 'customer');
    const more = screen.getByRole('button', { name: /^Show \d+ more in business apps/ });
    const before = screen.getAllByRole('listitem').length;
    await user.click(more);
    expect(screen.getAllByRole('listitem').length).toBeGreaterThan(before);
    expect(screen.queryByRole('button', { name: /more in business apps/ })).toBeNull();
  });

  it('goes from the app to what it can do', async () => {
    const onAdd = open();
    await user.click(
      screen.getByRole('button', { name: /^Look something up in a business app/ }),
    );
    await expectNoAxeViolations();
    // Only what reads, as the choice said.
    const search = screen.getByLabelText('What should it do?');
    await user.type(search, 'invoice');
    expect(screen.queryByRole('button', { name: /draft invoice in Odoo/ })).toBeNull();
    expect(
      screen.getAllByRole('button', { name: /List unpaid invoices in/ }).length,
    ).toBeGreaterThan(3);
    await user.clear(search);
    await user.type(search, 'qwertz');
    expect(screen.getByText(/^No action has these words/)).toBeVisible();
    await user.clear(search);
    await user.click(screen.getByRole('button', { name: /^HubSpot/ }));
    expect(screen.getAllByText('Adds or changes').length).toBeGreaterThan(0);
    expect(screen.getByText(/^Made from the documentation of HubSpot/)).toBeVisible();
    await user.click(screen.getByRole('button', { name: /^Find a contact/ }));
    expect(onAdd).toHaveBeenCalledWith(
      expect.objectContaining({ label: 'Find a contact in HubSpot' }),
      expect.anything(),
    );
  });
});

describe('a step of a business app', () => {
  it('fills in an invoice with its lines', async () => {
    await connect();
    const container = await edit(DRAFT);
    await user.type(screen.getByLabelText('Customer'), 'Bakery Janssens');
    const due = screen.getByLabelText('Due date');
    await user.type(due, '30 maybe');
    expect(screen.queryByRole('alert')).toBeNull();
    await user.tab();
    expect(due).toHaveAccessibleDescription(/date/i);
    expect(due).toBeInvalid();
    await user.clear(due);
    await user.type(due, '2027-01-31');

    const line = within(screen.getByRole('group', { name: 'Line 1' }));
    const add = screen.getByRole('button', { name: 'Add a line' });
    expect(add).toBeDisabled();
    await user.type(line.getByLabelText('Description'), 'Bread');
    await user.type(line.getByLabelText(/^Price without tax/), '12,50');
    await user.selectOptions(line.getByLabelText('VAT'), '6 % (Belgium)');
    await user.click(add);
    const second = within(screen.getByRole('group', { name: 'Line 2' }));
    await user.type(second.getByLabelText('Description'), 'Cake');
    await expectNoAxeViolations(container);
    await user.click(screen.getByRole('button', { name: 'Remove line 2' }));

    const { fields } = kept.config.appAction ?? DRAFT;
    expect(fields).toMatchObject({ customer: 'Bakery Janssens', due: '2027-01-31' });
    expect(JSON.parse(fields.lines ?? '')).toEqual([
      { description: 'Bread', price: '12,50', vat: expect.any(String) as string },
    ]);
    // An emptied field leaves nothing behind.
    await user.clear(due);
    expect(kept.config.appAction?.fields).not.toHaveProperty('due');
  });

  it('keeps the other fields open while the last one is emptied', async () => {
    await connect();
    await edit({ ...DRAFT, fields: { title: 'X' } });
    const title = screen.getByLabelText(/^Title on the invoice/);
    expect(title).toBeVisible();
    await user.clear(title);
    expect(title).toBeVisible();
    expect(kept.config.appAction?.fields).toEqual({});
  });

  it('takes the customer and all lines from an earlier step', async () => {
    await connect();
    await edit(DRAFT);
    const insert = screen.getByLabelText('Insert a result or input into Customer…');
    const id = within(insert).getByRole<HTMLOptionElement>('option', {
      name: /number in the app.*Look/i,
    });
    await user.selectOptions(insert, id);
    expect(kept.config.appAction?.fields.customer).toBe('{{node.find.id}}');
    const all = screen.getByLabelText('Take all lines from an earlier step…');
    await user.selectOptions(
      all,
      within(all).getByRole<HTMLOptionElement>('option', { name: /^Result.*Look/ }),
    );
    expect(kept.config.appAction?.fields.lines).toBe('{{node.find.output}}');
    expect(screen.getByText(/It needs these columns: Description;/)).toBeVisible();
    await user.click(
      screen.getByRole('button', { name: 'Fill in the lines here instead' }),
    );
    expect(screen.getByRole('group', { name: 'Line 1' })).toBeVisible();
  });

  it('tries what only reads and gives its values to the next steps', async () => {
    await connect();
    await edit(FIND);
    const tryIt = screen.getByRole('button', { name: 'Try it now' });
    await user.type(screen.getByLabelText(/^Name/), 'Janssens');
    await user.click(tryIt);
    const found = await screen.findByRole('region', { name: 'What it found' }, SOON);
    expect(within(found).getByRole('columnheader', { name: 'Email' })).toBeVisible();
    expect(within(found).getAllByRole('row').length).toBeGreaterThan(1);
    if (kept.workflow === null) throw new Error('fixture');
    expect(await sampleValues(kept.workflow)).toMatchObject({
      'node.make.output': expect.stringContaining('Janssens') as string,
      'node.make.count': expect.any(String) as string,
    });
    await user.click(screen.getByText('What the next steps can use'));
    expect(screen.getByText('The whole list')).toBeVisible();
  });

  it('rehearses what changes something instead of trying it', async () => {
    await connect();
    const tried = vi.spyOn(backend, 'tryAppAction');
    await edit(DRAFT);
    expect(screen.queryByRole('button', { name: 'Try it now' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Rehearse the workflow' }));
    expect(useAppStore.getState().pendingIntent).toEqual({ kind: 'rehearse' });
    expect(tried).not.toHaveBeenCalled();
  });

  it('connects the app from the step and chooses the new connection', async () => {
    await edit({ ...DRAFT, account: '' });
    await user.click(screen.getByRole('button', { name: 'Connect Pennylane' }));
    await user.type(screen.getByLabelText('API token'), 'made-up');
    await user.click(screen.getByRole('button', { name: 'Connect' }));
    await waitFor(() => expect(kept.config.appAction?.account).toBe('Pennylane'), SOON);
    expect(
      await screen.findByRole('option', { name: 'Pennylane (Sample Company)' }),
    ).toBeInTheDocument();
  });

  it('says that a connection is not on this computer, as after an import', async () => {
    await edit(DRAFT);
    expect(
      screen.getByRole('option', { name: 'Shop (not on this computer)' }),
    ).toBeInTheDocument();
    expect(screen.getByText(/“Shop”.*not on this computer/)).toBeVisible();
  });

  it('asks Microsoft for one thing more when the account lacks it', async () => {
    await backend.beginOutlookSignIn();
    const account = await backend.finishOutlookSignIn();
    if (account === null) throw new Error('not connected');
    await edit({
      app: 'excel',
      action: 'read-rows',
      account: account.address,
      fields: {},
    });
    expect(
      await screen.findByText(`${account.address} may not use Excel yet.`, {
        exact: false,
      }),
    ).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Sign in to allow it' }));
    expect(
      screen.getByRole('dialog', { name: `Allow Excel for ${account.address}` }),
    ).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Sign in at Microsoft' }));
    await waitFor(
      () => expect(screen.queryByText(/may not use Excel yet/)).not.toBeInTheDocument(),
      SOON,
    );
  });

  it('names the columns of a table in Excel', async () => {
    await edit({ app: 'excel', action: 'add-row', account: '', fields: {} });
    await user.type(screen.getByLabelText('Column 1'), 'Customer');
    await user.type(screen.getByLabelText('Value for Customer'), 'Bakery');
    await user.click(screen.getByRole('button', { name: 'Add a column' }));
    await user.type(screen.getByLabelText('Column 2'), 'Total');
    expect(JSON.parse(kept.config.appAction?.fields.values ?? '')).toEqual({
      Customer: 'Bakery',
      Total: '',
    });
    await user.click(screen.getByRole('button', { name: 'Remove Total' }));
    expect(JSON.parse(kept.config.appAction?.fields.values ?? '')).toEqual({
      Customer: 'Bakery',
    });
  });

  it('changes the action, and keeps what fits', async () => {
    await connect();
    await edit({ ...FIND, fields: { name: 'Janssens' } });
    await user.click(screen.getByRole('button', { name: 'Change' }));
    await user.click(screen.getByRole('button', { name: /^Add a customer/ }));
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', {
        name: 'Replace it',
      }),
    );
    await waitFor(() =>
      expect(kept.config.appAction).toEqual({
        app: 'pennylane',
        action: 'add-customer',
        account: 'Shop',
        fields: { name: 'Janssens' },
      }),
    );
  });

  it('turns into a web page and back without losing the fields', async () => {
    await connect();
    await edit({ ...FIND, fields: { name: 'Janssens' } });
    await user.click(
      screen.getByRole('button', { name: 'Use a web page or another service instead' }),
    );
    expect(kept.config).toEqual({ http: { url: '' } });
    await user.click(screen.getByRole('button', { name: 'Choose a business app' }));
    await user.click(screen.getByRole('button', { name: /^Pennylane/ }));
    await user.click(screen.getByRole('button', { name: /^Find a customer/ }));
    expect(kept.config.appAction).toMatchObject({
      action: 'find-customer',
      account: 'Shop',
    });
  });

  it('offers other actions when it does not know one', async () => {
    render(
      <Editor
        first={withAction({ app: 'pennylane', action: 'fly', account: '', fields: {} })}
      />,
    );
    expect(
      screen.getByText(/This version of Orchevia does not know this action/),
    ).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Choose an action' }));
    await user.click(screen.getByRole('button', { name: /^Odoo/ }));
    await user.click(screen.getByRole('button', { name: /^List orders/ }));
    await waitFor(() => expect(kept.config.appAction?.app).toBe('odoo'));
  });

  it('leaves keys to the desktop app in a paired browser', async () => {
    await connect();
    vi.spyOn(backendModule, 'pairedBrowser').mockReturnValue(
      {} as backendModule.PairedBrowser,
    );
    await edit(DRAFT);
    expect(screen.queryByRole('button', { name: 'Connect another one' })).toBeNull();
    expect(screen.getByText(/^Connect apps in the desktop app\./)).toBeVisible();
  });
});

describe('what was tried with a real account', () => {
  const LINE = (name: string): RegExp =>
    new RegExp(
      `Made from the documentation of ${name}\\. Not tested with a real account`,
    );
  const TRIED = { on: '2027-01-15', account: 'trial' };
  const pennylane = businessApp('pennylane');
  const outlook = businessApp('calendar');
  const find = knownAction(FIND)?.deed;
  if (pennylane === undefined || outlook === undefined || find === undefined)
    throw new Error('fixture');

  const connectWindow = (app = pennylane): void => {
    render(
      <AppConnect app={app} connections={[]} onClose={vi.fn()} onConnected={vi.fn()} />,
    );
  };

  it('is said in the step until that action was tried', async () => {
    await connect();
    const first = await edit(FIND);
    expect(within(first).getByText(LINE('Pennylane'))).toBeVisible();
    cleanup();
    find.tested = TRIED;
    try {
      const tried = await edit(FIND);
      expect(within(tried).queryByText(LINE('Pennylane'))).toBeNull();
      cleanup();
      // Another action of the app was not.
      expect(within(await edit(DRAFT)).getByText(LINE('Pennylane'))).toBeVisible();
    } finally {
      delete find.tested;
    }
  });

  it('is said where an app is connected, also for an account of Microsoft', async () => {
    connectWindow();
    expect(screen.getByText(LINE('Pennylane'))).toBeVisible();
    cleanup();
    connectWindow(outlook);
    expect(await screen.findByText(LINE('Outlook calendar'))).toBeVisible();
    cleanup();
    pennylane.tested = TRIED;
    try {
      connectWindow();
      expect(screen.queryByText(LINE('Pennylane'))).toBeNull();
    } finally {
      delete pennylane.tested;
    }
  });
});

describe('“+ Add an app”', () => {
  it('finds business apps by what they can do and connects them', async () => {
    render(
      <main>
        <McpEditor
          initial={{ id: 'new', name: '', command: '', args: [], enabled: true }}
          servers={[]}
          onCancel={vi.fn()}
          onSave={vi.fn()}
        />
      </main>,
    );
    const shown = (): HTMLElement =>
      screen.getByRole('region', { name: 'Business apps with ready actions' });
    expect(within(shown()).getAllByRole('button').length).toBeLessThan(9);
    await user.click(
      within(shown()).getByRole('button', { name: /^Show all \d+ business apps/ }),
    );
    expect(within(shown()).getAllByRole('button').length).toBeGreaterThan(12);
    await user.type(screen.getByLabelText('Search apps'), 'booking');
    expect(
      within(shown())
        .getAllByRole('button')
        .map((tile) => tile.textContent),
    ).toEqual([expect.stringMatching(/Outlook calendar/) as string]);
    await user.clear(screen.getByLabelText('Search apps'));
    await user.type(screen.getByLabelText('Search apps'), 'pennylane');
    await user.click(within(shown()).getByRole('button', { name: /^Pennylane/ }));
    expect(screen.getByText('Create a draft invoice.')).toBeVisible();
    await expectNoAxeViolations();
    const connectIt = await screen.findByRole('button', { name: 'Connect Pennylane' });
    await waitFor(() => expect(connectIt).toBeEnabled());
    await user.click(connectIt);
    await user.type(screen.getByLabelText('API token'), 'made-up');
    await user.click(screen.getByRole('button', { name: 'Connect' }));
    expect(
      await screen.findByText(/“Pennylane” is connected\./, undefined, SOON),
    ).toBeVisible();
    await act(async () => {
      expect(await backend.listAppConnections()).toHaveLength(1);
    });
  });
});
