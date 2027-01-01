import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createDefaultProfile } from '../lib/agents';
import { ASSISTANTS, type AssistantView } from '../lib/assistants';
import * as access from '../lib/backend';
import { __setMockBackendForTests } from '../lib/backend';
import { PERSONAL_SETTING, WORK_ROLES } from '../lib/personal';
import { useAppStore } from '../store';
import { expectNoAxeViolations } from '../test/axe';
import { AssistantsOffer } from './AssistantsOffer';
import { AssistantsView } from './AssistantsView';
import { ConfirmHost } from './ConfirmDialog';

let backend: ReturnType<typeof __setMockBackendForTests>;
const pristine = useAppStore.getState();

beforeEach(async () => {
  localStorage.clear();
  vi.restoreAllMocks();
  useAppStore.setState(pristine, true);
  backend = __setMockBackendForTests();
  await backend.saveAgentProfile({ ...createDefaultProfile('claude'), name: 'Writer' });
  await act(() => useAppStore.getState().refreshAll());
});

const button = (name: string | RegExp): HTMLElement =>
  screen.getByRole('button', { name });
const cardOf = async (name: string): Promise<HTMLElement> => {
  const heading = await screen.findByRole('heading', { name });
  const card = heading.closest('li');
  if (card === null) throw new Error(name);
  return card;
};
async function setUp(
  id = 'front-desk',
  jobs = ['guest-replies', 'arrivals'],
): Promise<AssistantView> {
  const writer = (await backend.listAgentProfiles())[0]?.id ?? '';
  const view = await backend.setUpAssistant({
    id,
    jobs,
    business: { about: 'We are Harbor House.', facts: {}, folder: '' },
    extra: '',
    profile: writer,
  });
  await act(() => useAppStore.getState().refreshWorkflows());
  useAppStore.setState({ assistantOpen: id });
  return view;
}

it('shows all seven with their jobs and what they never do', async () => {
  const { container } = render(<AssistantsView />);
  for (const { name, never, jobs } of ASSISTANTS) {
    const card = within(await cardOf(name));
    for (const line of never) expect(card.getByText(line)).toBeInTheDocument();
    for (const job of jobs) expect(card.getByText(job.name)).toBeInTheDocument();
    expect(card.getByRole('button', { name: 'Set it up' })).toBeInTheDocument();
  }
  await expectNoAxeViolations(container);
});

it('is set up in three steps, and nothing starts', async () => {
  const user = userEvent.setup();
  const { container } = render(<AssistantsView />);
  const card = within(await cardOf('Front desk'));
  await user.click(card.getByRole('button', { name: 'Set it up' }));
  const window = await screen.findByRole('dialog', { name: 'Set up Front desk' });
  // The most useful jobs are chosen, and the only AI.
  expect(screen.getByRole('checkbox', { name: /Answers to guests/ })).toBeChecked();
  expect(screen.getByRole('checkbox', { name: /Who arrives tomorrow/ })).toBeChecked();
  expect(screen.getByRole('checkbox', { name: /Answers to reviews/ })).not.toBeChecked();
  expect(screen.getByLabelText('AI that writes the drafts')).toHaveDisplayValue(/Writer/);
  await expectNoAxeViolations(window);
  await user.click(button('Next'));
  await user.type(screen.getByLabelText('About your business'), 'Nine rooms.');
  await user.type(screen.getByLabelText('Parking'), 'Free');
  await expectNoAxeViolations(window);
  await user.click(button('Next'));
  expect(window).toHaveTextContent('Nothing starts now.');
  expect(window).toHaveTextContent('It confirms no booking, change or cancellation.');
  await user.click(within(window).getByRole('button', { name: 'Set it up' }));

  expect(await screen.findAllByText('Not started')).toHaveLength(2);
  expect(screen.getByRole('heading', { name: 'Front desk' })).toBeInTheDocument();
  expect(screen.getByText(/Parking: Free/)).toBeInTheDocument();
  expect(await backend.listRuns()).toEqual([]);
  await expectNoAxeViolations(container);
});

it('asks before the set-up of an assistant closes with something in it', async () => {
  const user = userEvent.setup();
  render(
    <>
      <AssistantsView />
      <ConfirmHost />
    </>,
  );
  const open = async (): Promise<void> => {
    const card = within(await cardOf('Front desk'));
    await user.click(card.getByRole('button', { name: 'Set it up' }));
    await screen.findByRole('dialog', { name: 'Set up Front desk' });
    await user.click(button('Next'));
  };
  await open();
  await user.keyboard('{Escape}');
  expect(screen.queryByRole('dialog')).toBeNull();
  await open();
  await user.type(screen.getByLabelText('About your business'), 'Nine rooms.');
  await user.click(button('Next'));
  await user.keyboard('{Escape}');
  await user.click(await screen.findByRole('button', { name: 'Stay' }));
  await user.click(button('Back'));
  expect(screen.getByLabelText('About your business')).toHaveValue('Nine rooms.');
});

it('asks for a job, and for an AI only when a job needs one', async () => {
  const user = userEvent.setup();
  await act(async () => {
    for (const { id } of await backend.listAgentProfiles())
      await backend.deleteAgentProfile(id);
    await useAppStore.getState().refreshAll();
  });
  render(<AssistantsView />);
  const card = within(await cardOf('Bookkeeping'));
  await user.click(card.getByRole('button', { name: 'Set it up' }));
  await user.click(button('Next'));
  expect(
    screen.getByText('Connect an AI first, or choose only jobs that work without one.'),
  ).toBeInTheDocument();
  // It is connected over this window, which then has its answer.
  await user.click(button('Connect an AI'));
  expect(useAppStore.getState().connectAiOpen).toBe(true);
  act(() => useAppStore.setState({ profiles: [createDefaultProfile('codex')] }));
  expect(screen.getByLabelText('AI that writes the drafts')).toHaveDisplayValue(/Codex/);
  act(() => useAppStore.setState({ profiles: [] }));
  await user.click(screen.getByRole('checkbox', { name: /Invoices from mails/ }));
  await user.click(screen.getByRole('checkbox', { name: /Reminders for unpaid/ }));
  await user.click(button('Next'));
  expect(screen.getByText('Choose at least one job.')).toBeInTheDocument();
  await user.click(screen.getByRole('checkbox', { name: /Reminders for unpaid/ }));
  expect(screen.queryByText(/No AI is connected yet/)).toBeNull();
  await user.click(button('Next'));
  expect(screen.getByLabelText('About your business')).toBeInTheDocument();
});

it('keeps no AI that nobody chose, and shows who gets the first task', async () => {
  const user = userEvent.setup();
  render(<AssistantsView />);
  const card = within(await cardOf('Bookkeeping'));
  await user.click(card.getByRole('button', { name: 'Set it up' }));
  await user.click(screen.getByRole('checkbox', { name: /Invoices from mails/ }));
  // Only a job without an AI is left, so there is nothing to choose.
  expect(screen.getByRole('checkbox', { name: /Reminders for unpaid/ })).toBeChecked();
  expect(screen.queryByLabelText('AI that writes the drafts')).toBeNull();
  await user.click(button('Next'));
  await user.click(button('Next'));
  const window = screen.getByRole('dialog');
  await user.click(within(window).getByRole('button', { name: 'Set it up' }));
  await screen.findByText('Not started');
  expect((await backend.listAssistants()).list[0]?.profile).toBe('');

  await user.click(screen.getByRole('button', { name: 'Give it a task' }));
  expect(screen.getByLabelText('AI that writes the drafts')).toHaveDisplayValue(/Writer/);
  expect(screen.getByText(/and nothing is sent/)).toBeInTheDocument();
});

it('says that an agent of another system can act there', async () => {
  const user = userEvent.setup();
  await setUp();
  await act(async () => {
    const [writer] = await backend.listAgentProfiles();
    if (writer === undefined) throw new Error('writer');
    await backend.saveAgentProfile({
      ...writer,
      adapter: 'direct',
      extraArgs: [],
      executable: undefined,
      speed: undefined,
      connection: {
        service: 'n8n-agent',
        address: 'https://n8n.example.com/webhook/x/chat',
      },
    });
    await useAppStore.getState().refreshAll();
  });
  render(<AssistantsView />);
  await user.click(await screen.findByRole('button', { name: 'Give it a task' }));
  // The AI of the jobs is named too, so nobody has to remember it.
  expect(screen.getByLabelText('AI that writes the drafts')).toHaveDisplayValue(/Writer/);
  expect(screen.getByText(/can send or change things there/)).toBeInTheDocument();
  expect(screen.queryByText(/nothing is sent/)).toBeNull();
  await expectNoAxeViolations(screen.getByRole('dialog'));
});

describe('the page of one', () => {
  it('offers the way from trying to repeating', async () => {
    const user = userEvent.setup();
    const { jobs } = await setUp();
    render(<AssistantsView />);
    const replies = within(await cardOf('Answers to guests'));
    const view = useAppStore.getState().view;
    // Both windows open over the page, and closing them leads back to it.
    await user.click(replies.getByRole('button', { name: /made-up examples/ }));
    const examples = screen.getByRole('dialog', {
      name: 'Examples and tests · Answers to guests',
    });
    await expectNoAxeViolations(examples);
    await user.keyboard('{Escape}');
    await user.click(replies.getByRole('button', { name: 'Do it now' }));
    expect(
      screen.getByRole('dialog', { name: 'Start run · Answers to guests' }),
    ).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(useAppStore.getState().view).toBe(view);
    expect(replies.getByRole('button', { name: 'Do it now' })).toHaveFocus();
    const more = async (name: string): Promise<void> => {
      await user.click(replies.getByRole('button', { name: /^More for/ }));
      await user.click(replies.getByRole('menuitem', { name }));
    };
    await more('Work alongside me');
    expect(useAppStore.getState().alongside).toEqual({
      kind: 'begin',
      workflowId: jobs[0]?.workflowId,
      watcher: { kind: 'newMail' },
    });
    // What it still needs stands on the card, and not in the menu as well.
    await user.click(replies.getByRole('button', { name: /^More for/ }));
    expect(replies.queryByRole('menuitem', { name: 'Let it repeat' })).toBeNull();
    await user.keyboard('{Escape}');
    await user.click(
      replies.getByRole('button', { name: 'Connect mailbox: Answers to guests' }),
    );
    expect(useAppStore.getState()).toMatchObject({
      view: 'automations',
      pendingAutomation: { kind: 'watcher', workflowId: jobs[0]?.workflowId },
    });
  });

  it('starts a job from its page and shows the run', async () => {
    const user = userEvent.setup();
    const { jobs } = await setUp('front-desk', ['guest-replies']);
    render(<AssistantsView />);
    const replies = within(await cardOf('Answers to guests'));
    await user.click(replies.getByRole('button', { name: 'Do it now' }));
    const window = within(screen.getByRole('dialog'));
    for (const field of window.queryAllByRole('textbox'))
      if (field.getAttribute('aria-required') === 'true')
        await user.type(field, 'Is parking free?');
    await user.click(window.getByRole('button', { name: 'Start run' }));
    await waitFor(() => expect(useAppStore.getState().view).toBe('runs'));
    const [run] = await backend.listRuns();
    expect(run?.workflowId).toBe(jobs[0]?.workflowId);
    expect(useAppStore.getState().activeRunId).toBe(run?.id);
  });

  it('finds the columns of a table and keeps the choice', async () => {
    const user = userEvent.setup();
    await setUp('bookkeeping', ['payment-reminders']);
    render(<AssistantsView />);
    await user.click(
      await screen.findByRole('button', { name: /^Choose Your invoices/ }),
    );
    const window = await screen.findByRole('dialog', { name: /Your invoices/ });
    await user.type(screen.getByLabelText('File'), '/work/open.csv');
    await user.click(button('Look at its columns'));
    const amount = await screen.findByLabelText('Amount');
    expect(amount).toHaveValue('Total');
    expect(window).toHaveTextContent('1.250,50 · 86,40');
    expect(screen.getByLabelText('How amounts are written')).toHaveValue('comma');
    expect(screen.getByLabelText('How dates are written')).toHaveValue('dayFirst');
    await expectNoAxeViolations(window);
    // Nothing is guessed: what it does not know stays open.
    await user.selectOptions(screen.getByLabelText('Invoice'), '');
    await user.click(button('Use this table'));
    expect(screen.getByText('Choose the column for “Invoice”.')).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText('Invoice'), 'Number');
    await user.click(button('Use this table'));
    expect(await screen.findByText('/work/open.csv')).toBeInTheDocument();
  });

  it('gives a task, or offers the job that fits', async () => {
    const user = userEvent.setup();
    await setUp();
    render(<AssistantsView />);
    await user.click(await screen.findByRole('button', { name: 'Give it a task' }));
    const text = screen.getByLabelText('What should it prepare?');
    await user.type(text, 'Who arrives tomorrow, all arrivals');
    expect(screen.getByRole('button', { name: 'Use this job' })).toBeInTheDocument();
    await user.clear(text);
    await user.type(text, 'Write a sign for the pool');
    await user.type(screen.getByLabelText(/Files that it may read/), '/work/pool.txt');
    expect(screen.queryByRole('button', { name: 'Use this job' })).toBeNull();
    const window = screen.getByRole('dialog');
    await expectNoAxeViolations(window);
    await user.click(within(window).getByRole('button', { name: 'Do it now' }));
    await waitFor(() => expect(useAppStore.getState().view).toBe('runs'));
    const [run] = await backend.listRuns();
    expect(run?.inputs?.['task']).toBe('Write a sign for the pool');
  });

  it('keeps a task that did not start, also when its window was closed', async () => {
    const user = userEvent.setup();
    await setUp();
    let fail = (): void => undefined;
    vi.spyOn(backend, 'giveAssistantTask').mockImplementation(
      () =>
        new Promise((_, reject) => {
          fail = () => reject(new Error('The computer does not answer.'));
        }),
    );
    render(<AssistantsView />);
    const open = async (): Promise<HTMLElement> => {
      await user.click(await screen.findByRole('button', { name: 'Give it a task' }));
      return screen.getByLabelText('What should it prepare?');
    };
    const text = await open();
    await user.type(text, 'Write a sign for the pool');
    const window = within(screen.getByRole('dialog'));
    await user.click(window.getByRole('button', { name: 'Do it now' }));
    expect(text).toHaveAttribute('readonly');
    await user.click(window.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    act(fail);
    expect(await open()).toHaveValue('Write a sign for the pool');
  });

  it('keeps a task that was left for the job that fits', async () => {
    const user = userEvent.setup();
    await setUp();
    const page = render(<AssistantsView />);
    const open = async (): Promise<HTMLElement> => {
      await user.click(await screen.findByRole('button', { name: 'Give it a task' }));
      return screen.getByLabelText('What should it prepare?');
    };
    await user.type(await open(), 'Who arrives tomorrow, all arrivals');
    await user.type(screen.getByLabelText(/Files that it may read/), '/work/list.txt');
    await user.click(screen.getByRole('button', { name: 'Use this job' }));
    // The job opens over the page, which still has the task when it is closed.
    expect(
      screen.getByRole('dialog', { name: 'Start run · Who arrives tomorrow' }),
    ).toBeInTheDocument();
    page.unmount();
    render(<AssistantsView />);
    expect(await open()).toHaveValue('Who arrives tomorrow, all arrivals');
    expect(screen.getByLabelText(/Files that it may read/)).toHaveValue('/work/list.txt');
    await user.click(button('Cancel'));
    expect(await open()).toHaveValue('');
  });

  it('asks before a window with something typed in it closes', async () => {
    const user = userEvent.setup();
    await setUp();
    render(
      <>
        <AssistantsView />
        <ConfirmHost />
      </>,
    );
    for (const [opener, field] of [
      ['Give it a task', 'What should it prepare?'],
      ['Change what it knows', 'About your business'],
    ] as const) {
      await user.click(await screen.findByRole('button', { name: opener }));
      await user.keyboard('{Escape}');
      expect(screen.queryByRole('dialog')).toBeNull();
      await user.click(screen.getByRole('button', { name: opener }));
      await user.type(screen.getByLabelText(field), ' and more');
      await user.keyboard('{Escape}');
      await user.click(await screen.findByRole('button', { name: 'Stay' }));
      expect(screen.getByLabelText<HTMLInputElement>(field).value).toMatch(/ and more$/);
      await user.keyboard('{Escape}');
      await user.click(await screen.findByRole('button', { name: 'Leave' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    }
    // It was thrown away on purpose, so it does not come back.
    await user.click(screen.getByRole('button', { name: 'Give it a task' }));
    expect(screen.getByLabelText('What should it prepare?')).toHaveValue('');
  });

  it('changes what it knows and removes itself', async () => {
    const user = userEvent.setup();
    const { jobs } = await setUp();
    render(<AssistantsView />);
    await user.click(await screen.findByRole('button', { name: 'Change what it knows' }));
    const about = screen.getByLabelText('About your business');
    await user.clear(about);
    await user.type(about, 'We moved.');
    await user.click(button('Save'));
    expect(await screen.findByText('We moved.')).toBeInTheDocument();

    await user.click(button('Remove it'));
    const window = screen.getByRole('dialog', { name: 'Remove Front desk' });
    expect(screen.getByRole('radio', { name: /Keep them/ })).toBeChecked();
    await expectNoAxeViolations(window);
    await user.click(screen.getByRole('radio', { name: /Delete them too/ }));
    await user.click(button('Remove it and delete its workflows'));
    expect(
      await screen.findByRole('heading', { name: 'Assistants' }),
    ).toBeInTheDocument();
    expect(await backend.getWorkflow(jobs[0]?.workflowId ?? '')).toBeNull();
  });

  it('names the AI and what it can do to a browser that only starts tasks', async () => {
    const user = userEvent.setup();
    await setUp();
    vi.spyOn(access, 'mayEdit').mockReturnValue(false);
    const setsUp = vi.spyOn(backend, 'setUpAssistant');
    const gives = vi.spyOn(backend, 'giveAssistantTask');
    const writer = useAppStore.getState().profiles[0];
    if (writer === undefined) throw new Error('no AI');
    const open = async (): Promise<HTMLElement> => {
      await user.click(await screen.findByRole('button', { name: 'Give it a task' }));
      return screen.getByRole('dialog', { name: 'A task for Front desk' });
    };
    const acts = /can send or change things there/;
    const { unmount } = render(<AssistantsView />);
    let window = within(await open());
    expect(window.getByText(/^Writer/)).toBeInTheDocument();
    expect(window.getByText(/It gets the texts that a job works with/)).toBeVisible();
    expect(window.queryByText(acts)).toBeNull();
    expect(window.queryByRole('combobox')).toBeNull();
    unmount();

    // This one works in its own system.
    const connection = {
      service: 'n8n-agent',
      address: 'https://n8n.example.com/webhook/x/chat',
      files: 'none' as const,
      web: false,
    };
    useAppStore.setState({ profiles: [{ ...writer, connection }] });
    const second = render(<AssistantsView />);
    const dialog = await open();
    window = within(dialog);
    expect(window.getByText(acts)).toBeInTheDocument();
    expect(window.queryByText(/nothing is sent/)).toBeNull();
    await expectNoAxeViolations(dialog);
    second.unmount();

    // The AI is gone. The only other one is not taken for it, and this browser
    // cannot choose it.
    useAppStore.setState({ profiles: [{ ...writer, id: 'other' }] });
    render(<AssistantsView />);
    window = within(await open());
    expect(
      window.getByText(/A device with full control has to choose one/),
    ).toBeInTheDocument();
    await user.type(window.getByLabelText('What should it prepare?'), 'A sign');
    expect(window.getByRole('button', { name: 'Do it now' })).toBeDisabled();
    expect(setsUp).not.toHaveBeenCalled();
    expect(gives).not.toHaveBeenCalled();
  });

  it('shows a task that has begun, also when the first look at it fails', async () => {
    const user = userEvent.setup();
    await setUp();
    render(<AssistantsView />);
    await user.click(await screen.findByRole('button', { name: 'Give it a task' }));
    const dialog = screen.getByRole('dialog', { name: 'A task for Front desk' });
    await user.type(
      within(dialog).getByLabelText('What should it prepare?'),
      'A sign for the pool',
    );
    const gives = vi.spyOn(backend, 'giveAssistantTask');
    vi.spyOn(backend, 'listRuns').mockRejectedValue(new Error('Offline.'));
    await user.click(within(dialog).getByRole('button', { name: 'Do it now' }));
    await waitFor(() => expect(useAppStore.getState().view).toBe('runs'));
    expect(gives).toHaveBeenCalledOnce();
    const started = (await gives.mock.results[0]?.value) as { runId: string };
    expect(useAppStore.getState().activeRunId).toBe(started.runId);
    expect(useAppStore.getState().uiNotices.map(({ content }) => content)).toEqual([
      expect.stringMatching(/^The run has started, but it could not be shown yet\./),
    ]);
  });

  it('only shows itself to a browser that may look', async () => {
    await setUp();
    vi.spyOn(access, 'mayEdit').mockReturnValue(false);
    vi.spyOn(access, 'mayRun').mockReturnValue(false);
    render(<AssistantsView />);
    await screen.findByRole('heading', { name: 'Front desk' });
    for (const name of [
      'Give it a task',
      'Do it now',
      'Remove it',
      'Change what it knows',
      'Add jobs',
    ])
      expect(screen.queryByRole('button', { name })).toBeNull();
    expect(screen.queryByRole('button', { name: /^More for/ })).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Open the workflow' })).toHaveLength(2);
  });
});

describe('the offer on Home', () => {
  it('names the assistant for the work of the person', async () => {
    const user = userEvent.setup();
    render(<AssistantsOffer work={['writer', 'hospitality']} />);
    expect(
      await screen.findByText(/such as “Answers to guests”/, { exact: false }),
    ).toBeInTheDocument();
    await user.click(button('Look at it'));
    expect(useAppStore.getState()).toMatchObject({
      view: 'assistants',
      assistantOpen: 'front-desk',
    });
  });

  it('is general for somebody with a business, and closes for good', async () => {
    const user = userEvent.setup();
    const { unmount } = render(<AssistantsOffer work={['founder']} />);
    await user.click(
      await screen.findByRole('button', { name: 'Look at the assistants' }),
    );
    expect(useAppStore.getState()).toMatchObject({
      view: 'assistants',
      assistantOpen: null,
    });
    await user.click(button('Dismiss the assistants'));
    expect(screen.queryByText('Do you run a small business?')).toBeNull();
    unmount();
    render(<AssistantsOffer work={['founder']} />);
    await act(() => Promise.resolve());
    expect(screen.queryByText('Do you run a small business?')).toBeNull();
  });

  it('is not there for other work, or when one is set up', async () => {
    const { container, unmount } = render(<AssistantsOffer work={['developer']} />);
    await act(() => Promise.resolve());
    expect(container).toBeEmptyDOMElement();
    unmount();
    await setUp();
    const again = render(<AssistantsOffer work={['hospitality']} />);
    await act(() => Promise.resolve());
    expect(again.container).toBeEmptyDOMElement();
  });
});

it('shows the assistant for the work of the person first', async () => {
  await access
    .getBackend()
    .setSetting(PERSONAL_SETTING, JSON.stringify({ roles: ['hr'], tasks: [] }));
  const { container } = render(<AssistantsView />);
  const mine = within(await screen.findByRole('list', { name: 'For your work' }));
  expect(mine.getAllByRole('heading').map((one) => one.textContent)).toEqual([
    'Recruitment',
  ]);
  expect(screen.queryByRole('heading', { name: 'Bookkeeping' })).toBeNull();
  await userEvent.click(button('Show the other 6'));
  expect(screen.getByRole('heading', { name: 'For other work' })).toHaveFocus();
  expect(screen.getByRole('heading', { name: 'Bookkeeping' })).toBeVisible();
  await expectNoAxeViolations(container);
});

it('begins with the one for the work, also for somebody with a business of their own', async () => {
  await backend.setSetting(
    PERSONAL_SETTING,
    JSON.stringify({ roles: ['founder', 'hospitality'], tasks: [] }),
  );
  render(<AssistantsView />);
  await screen.findByRole('heading', { name: 'Front desk' });
  await waitFor(() => {
    const names = screen
      .getAllByRole('heading')
      .map((one) => one.textContent)
      .filter((name) => name === 'Front desk' || name === 'Bookkeeping');
    expect(names).toEqual(['Front desk', 'Bookkeeping']);
  });
});

describe('for work that has no assistant', () => {
  const show = async (profile: object): Promise<HTMLElement> => {
    await backend.setSetting(PERSONAL_SETTING, JSON.stringify(profile));
    const { container } = render(<AssistantsView />);
    await screen.findByText('The assistants here are for small businesses');
    return container;
  };

  it('says what it knows, and offers what is ready for that work first', async () => {
    const container = await show({ roles: ['developer', 'writer'], tasks: [] });
    expect(
      screen.getByText(/^Settings says what you do: Developer, Writer or editor\./),
    ).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Set it up' })).toBeNull();
    const ready = within(
      screen.getByRole('list', { name: 'Ready-made workflows for what you do' }),
    );
    expect(ready.getAllByRole('listitem')).toHaveLength(4);
    await expectNoAxeViolations(container);
    await userEvent.click(button('Show all assistants'));
    expect(screen.getAllByRole('button', { name: 'Set it up' })).toHaveLength(7);
    expect(screen.queryByRole('button', { name: 'Show all assistants' })).toBeNull();
    await userEvent.click(button('Look at Implement a Task in Templates'));
    expect(useAppStore.getState()).toMatchObject({
      view: 'templates',
      templateQuery: 'Implement a Task',
    });
  });

  it('drafts another one from an idea for that work, or from the own idea', async () => {
    await show({ roles: ['designer'], tasks: [] });
    const idea = WORK_ROLES.find(({ id }) => id === 'designer')?.ideas[0] ?? '';
    expect(screen.getByText(new RegExp(idea.slice(0, 40)))).toBeVisible();
    await userEvent.click(button('Build with AI'));
    expect(useAppStore.getState()).toMatchObject({
      view: 'workflows',
      pendingIntent: { kind: 'generate', goal: idea },
    });
    cleanup();
    await show({ roles: ['designer'], tasks: [], ideas: ['Sort my photos'] });
    await userEvent.click(button('Build with AI'));
    expect(useAppStore.getState().pendingIntent).toEqual({
      kind: 'generate',
      goal: 'Sort my photos',
    });
  });

  it('leaves out what was added already', async () => {
    const [first] = WORK_ROLES.find(({ id }) => id === 'designer')?.templates ?? [];
    const template = useAppStore
      .getState()
      .builtinTemplates.find(({ id }) => id === first);
    if (template === undefined) throw new Error('no template');
    await backend.saveWorkflow({ ...template.workflow, name: template.name });
    await act(() => useAppStore.getState().refreshWorkflows());
    await show({ roles: ['designer'], tasks: [] });
    expect(
      screen.queryByRole('button', { name: `Look at ${template.name} in Templates` }),
    ).toBeNull();
    expect(
      screen.getAllByRole('button', { name: /^Look at .* in Templates$/ }),
    ).toHaveLength(2);
  });
});

it('keeps one that is set up in sight for other work too', async () => {
  await setUp();
  useAppStore.setState({ assistantOpen: null });
  await backend.setSetting(
    PERSONAL_SETTING,
    JSON.stringify({ roles: ['developer'], tasks: [] }),
  );
  render(<AssistantsView />);
  const there = within(await screen.findByRole('list', { name: 'Set up already' }));
  expect(there.getByRole('button', { name: 'Open' })).toBeVisible();
});

it.each([['founder'], ['localBusiness'], ['other']])(
  'shows all of them for %s',
  async (role) => {
    await backend.setSetting(
      PERSONAL_SETTING,
      JSON.stringify({ roles: [role], tasks: [] }),
    );
    render(<AssistantsView />);
    expect(await screen.findAllByRole('button', { name: 'Set it up' })).toHaveLength(7);
    expect(screen.queryByRole('button', { name: /^Show the other/ })).toBeNull();
  },
);

it('opens the window of an assistant that another page asked for', async () => {
  const user = userEvent.setup();
  useAppStore.setState({ assistantOpen: 'bookkeeping' });
  render(<AssistantsView />);
  const window = await screen.findByRole('dialog');
  expect(window).toHaveAccessibleName(/Bookkeeping/);
  await user.keyboard('{Escape}');
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(useAppStore.getState().assistantOpen).toBeNull();
});
