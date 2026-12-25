import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDefaultProfile } from '../lib/agents';
import * as backendModule from '../lib/backend';
import { __setMockBackendForTests, type Backend } from '../lib/backend';
import { useAppStore } from '../store';
import { expectNoAxeViolations } from '../test/axe';
import { bill, invoices, keep, PLACE } from '../test/records';
import { InboxView } from './InboxView';
import { __forgetCorrectionsForTests } from './RecordCard';
import { RecordsView } from './RecordsView';
import { RunRecords } from './WaitingRecords';

// Every test waits for runs of the preview, which take their time.
vi.setConfig({ testTimeout: 30_000 });

let backend: Backend;
let workflow: string;
let lastRun = '';

beforeEach(async () => {
  localStorage.clear();
  __forgetCorrectionsForTests();
  backend = __setMockBackendForTests();
  useAppStore.setState({
    view: 'records',
    recordsPlace: null,
    notifications: [],
    runs: [],
    activeRuns: [],
    workflows: [],
    pairedConnection: null,
  });
  workflow = (await backend.saveWorkflow(invoices())).id;
  await keep(backend, workflow, [
    bill('Blue Harbor', 'INV-7', '120.00'),
    bill('Pine Studio', 'INV-7', '120.00'),
  ]);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** Four entries that wait: changed, missing, unclear and unusual. */
async function four(): Promise<void> {
  lastRun = await keep(backend, workflow, [
    bill('Blue Harbor', 'INV-7', '135.00', 'harbor-7b.pdf'),
    bill('Blue Harbor', 'INV-8', '', 'harbor-8.pdf'),
    bill('مؤسسة النور', '٧', '1,250', 'نور.pdf'),
    bill('Müller & Söhne', 'R-3', '4000.00', 'müller.pdf'),
  ]);
}

const show = (): void => {
  render(
    <main>
      <RecordsView />
    </main>,
  );
};
const group = (name: RegExp): Promise<HTMLElement> =>
  screen.findByRole('region', { name });
const card = (name: string | RegExp): Promise<HTMLElement> =>
  screen.findByRole('article', { name });

/** The table on the disk that the preview keeps to itself. */
function table(): string {
  const { mockDisk } = backend as unknown as {
    mockDisk: () => Map<string, { text?: string }>;
  };
  const text = mockDisk.call(backend).get(PLACE)?.text ?? '';
  return text.replace(/^\uFEFF/, '');
}

describe('the entries of a table that wait', () => {
  it('stand in groups with the reason, the source and both rows', async () => {
    await four();
    show();
    const changed = within(await group(/^Changed/));
    expect(
      changed.getByText('harbor-7b.pdf', { selector: '.record-source' }),
    ).toBeVisible();
    const difference = within(changed.getByRole('table'));
    expect(difference.getByRole('rowheader', { name: 'Amount' })).toBeVisible();
    expect(difference.getByRole('cell', { name: '120.00' })).toBeVisible();
    expect(difference.getByRole('cell', { name: '135.00' })).toBeVisible();
    // Both rows are there before anybody presses.
    expect(changed.getByLabelText('The row in the table now')).toHaveTextContent(
      'Blue Harbor.pdf,Blue Harbor,INV-7,120.00',
    );
    expect(changed.getByLabelText('The row that replaces it')).toHaveTextContent(
      'harbor-7b.pdf,Blue Harbor,INV-7,135.00',
    );
    expect(changed.getByRole('button', { name: 'Replace the old row' })).toBeEnabled();
    expect(changed.getByRole('button', { name: 'Keep the old row' })).toBeEnabled();

    const missing = within(await group(/^Something is missing/));
    expect(missing.getByRole('button', { name: 'Leave it out' })).toBeEnabled();
    // Nothing to accept while the amount is missing.
    expect(missing.queryByRole('button', { name: 'Add this row' })).toBeNull();
    expect(within(await group(/^Not clear/)).getByRole('article')).toHaveTextContent(
      '1,250',
    );
    expect(
      within(await group(/^Unusual/)).getByRole('button', { name: 'Add this row' }),
    ).toBeEnabled();
    expect(screen.getByText(/4 entries need a look\. The table has 2 rows now\./));
    await expectNoAxeViolations();
  });

  it('replaces the row that it showed, and keeps the others', async () => {
    await four();
    show();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Replace the old row' }));
    await waitFor(() =>
      expect(screen.getByText(/^The row of .+ was replaced\.$/)).toBeVisible(),
    );
    expect(screen.queryByRole('region', { name: /^Changed/ })).toBeNull();
    expect(table().split('\n').slice(1)).toEqual([
      'harbor-7b.pdf,Blue Harbor,INV-7,135.00',
      'Pine Studio.pdf,Pine Studio,INV-7,120.00',
      '',
    ]);
    expect(screen.getAllByRole('article')).toHaveLength(3);
    // The button is gone, so the keyboard goes on at the top of the list.
    expect(screen.getByRole('heading', { name: 'Invoices.csv' })).toHaveFocus();
  });

  it('shows what a correction does before it saves anything', async () => {
    await four();
    show();
    const user = userEvent.setup();
    const missing = within(await group(/^Something is missing/));
    await user.click(missing.getByRole('button', { name: 'Correct a value' }));
    // It starts at what is missing.
    expect(missing.getByLabelText('Amount')).toHaveFocus();
    const number = missing.getByLabelText(/^Number/);
    await user.clear(number);
    await user.type(number, 'INV-7');
    await user.type(missing.getByLabelText(/^Amount/), '120.00');
    // The same record with the same amount is in the table already.
    expect(await missing.findByText('Already there')).toBeVisible();
    expect(missing.queryByRole('button', { name: 'Add this row' })).toBeNull();
    expect((await backend.reviewRecords(PLACE)).waiting).toBe(4);

    await user.clear(number);
    await user.type(number, 'INV-8');
    await user.click(await missing.findByRole('button', { name: 'Add this row' }));
    await waitFor(() =>
      expect(screen.getByText(/ was added to “Invoices\.csv”\.$/)).toBeVisible(),
    );
    expect(table()).toContain('harbor-8.pdf,Blue Harbor,INV-8,120.00\n');
    // The others are as they were.
    expect(screen.getAllByRole('article')).toHaveLength(3);
  });

  it('keeps the question about each corrected entry until it is answered', async () => {
    const profile = await backend.saveAgentProfile(createDefaultProfile('claude'));
    const flow = invoices('Read invoices', '/work/Read.csv');
    const [start, keeps, end] = flow.nodes;
    if (!start || !keeps || !end) throw new Error('It has three steps.');
    const agent = {
      id: 'read',
      type: 'agent' as const,
      label: 'Read the mails',
      position: { x: 0, y: 0 },
      config: { agentProfileId: profile.id, prompt: 'Read them.' },
    };
    flow.nodes = [start, agent, keeps, end];
    flow.edges = flow.nodes.slice(1).map((node, at) => ({
      id: `e${String(at)}`,
      source: flow.nodes[at]?.id ?? '',
      target: node.id,
    }));
    const saved = await backend.saveWorkflow(flow);
    useAppStore.setState({ workflows: [saved], recordsPlace: '/work/Read.csv' });
    await keep(backend, saved.id, [
      bill('Blue Harbor', 'INV-8', ''),
      bill('Pine Studio', 'INV-9', ''),
    ]);
    show();
    const user = userEvent.setup();
    for (const [name, amount] of [
      [/INV-8/, '80'],
      [/INV-9/, '90'],
    ] as const) {
      const entry = within(await card(name));
      await user.click(entry.getByRole('button', { name: 'Correct a value' }));
      await user.type(entry.getByLabelText(/^Amount/), amount);
      await user.click(await entry.findByRole('button', { name: 'Add this row' }));
      await waitFor(() => expect(screen.queryByRole('article', { name })).toBeNull());
    }
    const offer = await screen.findByRole('region', { name: 'Your correction' });
    await waitFor(() =>
      expect(offer).toHaveTextContent('One more correction comes after this one.'),
    );
    expect(offer).toHaveTextContent('“Amount” was missing, and it was “80”.');
    await user.click(within(offer).getByRole('button', { name: 'Just this time' }));
    expect(screen.getByRole('region', { name: 'Your correction' })).toHaveTextContent(
      '“Amount” was missing, and it was “90”.',
    );
  });

  it('says when a correction changes another entry', async () => {
    await keep(backend, workflow, [
      bill('Oak Print', 'A-1', '', 'oak-1.pdf'),
      bill('Oak Print', 'A-2', '2000.00', 'oak-2.pdf'),
    ]);
    show();
    const user = userEvent.setup();
    const missing = within(await group(/^Something is missing/));
    await user.click(missing.getByRole('button', { name: 'Correct a value' }));
    const number = missing.getByLabelText(/^Number/);
    await user.clear(number);
    await user.type(number, 'A-2');
    await user.type(missing.getByLabelText(/^Amount/), '2000.00');
    expect(await missing.findByText('This also changes other entries:')).toBeVisible();
    expect(
      missing.getByText(/^“.*A-2.*” changes from “Unusual” to “Already there”\.$/),
    ).toBeVisible();
  });

  it('offers both meanings of an unclear amount', async () => {
    await four();
    show();
    const user = userEvent.setup();
    const unclear = within(await group(/^Not clear/));
    await user.click(unclear.getByRole('button', { name: 'Correct a value' }));
    const choices = within(unclear.getByRole('group', { name: 'Amount is' }));
    expect(choices.getAllByRole('button').map((one) => one.textContent)).toEqual([
      '1250',
      '1.25',
    ]);
    await user.click(choices.getByRole('button', { name: '1250' }));
    await user.click(await unclear.findByRole('button', { name: 'Add this row' }));
    await waitFor(() => expect(table()).toContain('مؤسسة النور,٧,1250'));
  });

  it('keeps what was typed when the page is left', async () => {
    await four();
    show();
    const user = userEvent.setup();
    const missing = within(await group(/^Something is missing/));
    await user.click(missing.getByRole('button', { name: 'Correct a value' }));
    await user.type(missing.getByLabelText(/^Amount/), '88.00');
    cleanup();
    show();
    expect(
      within(await group(/^Something is missing/)).getByLabelText(/^Amount/),
    ).toHaveValue('88.00');
  });

  /** Two new entries that wait for a yes. */
  async function twoReady(): Promise<void> {
    const asking = invoices('Ask first');
    const step = asking.nodes.find((node) => node.id === 'keep')?.config.file;
    if (step?.records === undefined) throw new Error('The step keeps records.');
    step.records.ask = true;
    const { id } = await backend.saveWorkflow(asking);
    await keep(backend, id, [
      bill('Oak Print', 'A-1', '10.00'),
      bill('Oak Print', 'A-2', '20.00'),
    ]);
  }

  it('never adds an entry together with others while its correction is open', async () => {
    await twoReady();
    show();
    const user = userEvent.setup();
    const first = within(await card('Oak Print · A-1'));
    await user.click(first.getByRole('button', { name: 'Correct a value' }));
    await user.clear(first.getByLabelText(/^Amount/));
    await user.type(first.getByLabelText(/^Amount/), '1.00');
    expect(
      screen.getByText('Without 1 entry that you are correcting. Decide about it below.'),
    ).toBeVisible();
    await user.click(
      screen.getByRole('button', { name: 'Add 1 new row to “Invoices.csv”' }),
    );
    await waitFor(() => expect(screen.getAllByRole('article')).toHaveLength(1));
    expect(table()).toContain('Oak Print.pdf,Oak Print,A-2,20.00\n');
    expect(table()).not.toContain('A-1');
    // What was typed is still there, and is what the button of the entry writes.
    const again = within(await card('Oak Print · A-1'));
    expect(again.getByLabelText(/^Amount/)).toHaveValue('1.00');
    await user.click(await again.findByRole('button', { name: 'Add this row' }));
    await waitFor(() => expect(table()).toContain('Oak Print.pdf,Oak Print,A-1,1.00\n'));
  });

  it('protects an entry from the moment that its correction is open', async () => {
    await twoReady();
    show();
    const user = userEvent.setup();
    const first = within(await card('Oak Print · A-1'));
    await user.click(first.getByRole('button', { name: 'Correct a value' }));
    // Nothing is typed yet. The rest is added, and the person types meanwhile.
    let finish = (): void => undefined;
    const real = backend.decideRecords.bind(backend);
    vi.spyOn(backend, 'decideRecords').mockImplementationOnce(async (decisions) => {
      await new Promise<void>((resolve) => (finish = resolve));
      return real(decisions);
    });
    await user.click(
      screen.getByRole('button', { name: 'Add 1 new row to “Invoices.csv”' }),
    );
    await user.clear(first.getByLabelText(/^Amount/));
    await user.type(first.getByLabelText(/^Amount/), '1.00');
    finish();
    await waitFor(() => expect(screen.getAllByRole('article')).toHaveLength(1));
    expect(table()).not.toContain('A-1');
    const again = within(await card('Oak Print · A-1'));
    expect(again.getByLabelText(/^Amount/)).toHaveValue('1.00');
    // Closing it gives the entry back.
    await user.click(again.getByRole('button', { name: 'Do not correct it' }));
    expect(
      screen.getByRole('button', { name: 'Add 1 new row to “Invoices.csv”' }),
    ).toBeEnabled();
  });

  it('takes no more words for a correction that is being saved', async () => {
    await twoReady();
    show();
    const user = userEvent.setup();
    const first = within(await card('Oak Print · A-1'));
    await user.click(first.getByRole('button', { name: 'Correct a value' }));
    const amount = first.getByLabelText(/^Amount/);
    await user.clear(amount);
    await user.type(amount, '1.00');
    let finish = (): void => undefined;
    const real = backend.decideRecords.bind(backend);
    vi.spyOn(backend, 'decideRecords').mockImplementationOnce(async (decisions) => {
      await new Promise<void>((resolve) => (finish = resolve));
      return real(decisions);
    });
    await user.click(await first.findByRole('button', { name: 'Add this row' }));
    await user.type(amount, '9');
    expect(amount).toHaveValue('1.00');
    finish();
    await waitFor(() => expect(table()).toContain('Oak Print.pdf,Oak Print,A-1,1.00\n'));
  });

  it('adds all that are ready with one press, and says how many', async () => {
    await twoReady();
    show();
    await userEvent.click(
      await screen.findByRole('button', { name: 'Add 2 new rows to “Invoices.csv”' }),
    );
    await waitFor(() =>
      expect(screen.getByText('2 rows were added to “Invoices.csv”.')).toBeVisible(),
    );
    expect(table()).toContain(
      'Oak Print.pdf,Oak Print,A-1,10.00\nOak Print.pdf,Oak Print,A-2,20.00\n',
    );
    expect(screen.getByText('Everything is decided.')).toBeVisible();
  });

  it('tells the second of two devices that somebody was faster', async () => {
    await four();
    show();
    const replace = await screen.findByRole('button', { name: 'Replace the old row' });
    const { entries } = await backend.reviewRecords(PLACE);
    const one = entries.find((entry) => entry.outcome === 'revised');
    if (one === undefined) throw new Error('One is changed.');
    await backend.decideRecords([
      { id: one.id, revision: one.revision, do: 'keep', seen: one.seen },
    ]);
    await userEvent.click(replace);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Somebody decided about this entry already: the old row stays.',
    );
    expect(table()).toContain('Blue Harbor.pdf,Blue Harbor,INV-7,120.00\n');
    // The list is up to date again.
    await waitFor(() => expect(screen.getAllByRole('article')).toHaveLength(3));
  });

  it('takes back what was left out', async () => {
    await four();
    show();
    const user = userEvent.setup();
    const missing = within(await group(/^Something is missing/));
    await user.click(missing.getByRole('button', { name: 'Leave it out' }));
    await waitFor(() =>
      expect(screen.queryByRole('region', { name: /^Something is missing/ })).toBeNull(),
    );
    await user.click(screen.getByText('What was decided'));
    await user.click(screen.getByRole('button', { name: /^Look at it again: / }));
    expect(await group(/^Something is missing/)).toBeVisible();
  });

  it('can be looked at, and not decided, with less access', async () => {
    vi.spyOn(backendModule, 'mayRun').mockReturnValue(false);
    await four();
    show();
    expect(await card(/INV-8/)).toBeVisible();
    expect(
      screen.getByText(/^This browser can look at the entries, and not decide/),
    ).toBeVisible();
    for (const name of [
      /^Add/,
      'Replace the old row',
      'Keep the old row',
      'Leave it out',
      'Correct a value',
    ])
      expect(screen.queryByRole('button', { name })).toBeNull();
    await expectNoAxeViolations();
  });

  it('lets the person choose between tables', async () => {
    await four();
    const { id } = await backend.saveWorkflow(invoices('Orders', '/work/Orders.csv'));
    await keep(backend, id, [bill('Oak Print', 'A-1', '')]);
    show();
    const user = userEvent.setup();
    // The newest comes first.
    expect(await screen.findByRole('heading', { name: 'Orders.csv' })).toBeVisible();
    await user.selectOptions(screen.getByLabelText('Table'), PLACE);
    expect(await screen.findByRole('heading', { name: 'Invoices.csv' })).toBeVisible();
    await user.selectOptions(screen.getByLabelText('Table'), '/work/Orders.csv');
    await user.click(await screen.findByRole('button', { name: 'Leave it out' }));
    expect(await screen.findByText('Everything is decided.')).toBeVisible();
    // The other one can still be reached.
    await user.selectOptions(screen.getByLabelText('Table'), PLACE);
    expect(await screen.findByRole('heading', { name: 'Invoices.csv' })).toBeVisible();
  });

  it('says so when nothing waits', async () => {
    show();
    expect(
      await screen.findByRole('heading', { name: 'Nothing to look at' }),
    ).toBeVisible();
  });
});

describe('the way to the entries', () => {
  it('starts in the Inbox', async () => {
    await four();
    await act(() => useAppStore.getState().refreshNotifications());
    render(
      <main>
        <InboxView />
      </main>,
    );
    const section = within(
      await screen.findByRole('region', { name: 'Entries for your tables' }),
    );
    expect(section.getByText('4 entries need a look')).toBeVisible();
    // One line is enough: the notice says the same.
    expect(screen.queryByText(/4 entries for “Invoices\.csv” need a look/)).toBeNull();
    await expectNoAxeViolations();
    await userEvent.click(
      section.getByRole('button', { name: 'Look at the entries for Invoices.csv' }),
    );
    expect(useAppStore.getState()).toMatchObject({
      view: 'records',
      recordsPlace: PLACE,
    });
  });

  it('starts at the run', async () => {
    await four();
    render(
      <main>
        <RunRecords results={await backend.getRunResults(lastRun)} />
      </main>,
    );
    expect(screen.getByText(/^4 need a look\.$/)).toBeVisible();
    await userEvent.click(
      await screen.findByRole('button', { name: 'Look at the entries for Invoices.csv' }),
    );
    expect(useAppStore.getState()).toMatchObject({
      view: 'records',
      recordsPlace: PLACE,
    });
  });

  it('is not there for a rehearsal, which has no table', async () => {
    const { runId } = await backend.runWorkflow(
      workflow,
      { list: JSON.stringify([bill('Oak Print', 'A-1', '')]) },
      { rehearsal: true },
    );
    await vi.waitFor(async () =>
      expect((await backend.getRun(runId))?.status).toBe('succeeded'),
    );
    const { container } = render(
      <RunRecords results={await backend.getRunResults(runId)} />,
    );
    expect(container).toBeEmptyDOMElement();
  });
});
