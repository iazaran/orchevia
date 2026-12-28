import { useState } from 'react';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createDefaultProfile } from '../lib/agents';
import { __setMockBackendForTests, type Backend } from '../lib/backend';
import { EVERYTHING } from '../lib/private-mode';
import { ANSWERED, ASKING } from '../lib/questions';
import {
  opinionChoices,
  opinionQuestion,
  type Opinions,
  type SecondOpinion,
} from '../lib/second-opinion';
import type { StoredNodeResult, StoredRun, WorkflowNode } from '../lib/workflow';
import { useAppStore } from '../store';
import { RunsView } from './RunsView';
import { OpinionsView } from './SecondOpinion';
import { SecondOpinionEditor } from './SecondOpinionEditor';
import { WaitingRuns } from './WaitingRuns';

const ANSWER = 'A double room is 120 euros a night.';
const opinions: Opinions = {
  writer: 'Claude',
  by: [
    { id: 'codex', name: 'Codex', state: 'checked' },
    { id: 'local', name: 'Local', state: 'noAnswer', problem: 'It is not running.' },
  ],
  points: [
    {
      by: 'codex',
      says: 'disagrees',
      words: '120 euros',
      why: 'The list says another price.',
      quote: 'Double room: 140 euros',
      from: 'Price list',
      inAnswer: true,
      instead: '140 euros',
      end: 'open',
      reply: { does: 'defends', why: 'That was the price of last year.', quote: '120' },
    },
    {
      by: 'codex',
      says: 'agrees',
      words: 'double room',
      why: 'It is about this room.',
      quote: 'Double room',
      from: 'Price list',
      inAnswer: true,
    },
  ],
};
const choices = opinionChoices(opinions, ANSWER);
const row: StoredNodeResult = {
  id: 7,
  runId: 'run-1',
  nodeId: 'write',
  status: ASKING,
  stdout: ANSWER,
  stderr: '',
  startedAt: '2026-12-24T10:00:00Z',
  structuredJson: JSON.stringify({
    questions: opinionQuestion(opinions, choices),
    notDispatched: true,
    secondOpinion: { ...opinions, part: 'asks', choices },
  }),
};
const run: StoredRun = {
  id: 'run-1',
  workflowId: 'wf',
  status: 'paused',
  startedAt: '2026-12-24T10:00:00Z',
  finishedAt: '2026-12-24T10:01:00Z',
  execution: {
    options: {},
    resolvedLimits: {},
    questionsPause: { since: '2026-12-24T10:01:00Z' },
  },
};

const before = useAppStore.getState();
beforeEach(() => {
  localStorage.clear();
});
afterEach(() => {
  vi.restoreAllMocks();
  useAppStore.setState(before, true);
});

describe('the comparison', () => {
  it('shows each point with its quote, and whether Orchevia found it', async () => {
    render(<OpinionsView opinions={opinions} />);
    const view = screen.getByRole('region', { name: 'Second opinion' });
    expect(within(view).getByText('Codex disagrees with this answer.')).toBeVisible();
    expect(
      within(view).getByText(
        'Local did not check the answer: it said nothing. It is not running.',
      ),
    ).toBeVisible();
    const [first] = within(view).getAllByRole('listitem').slice(1);
    expect(first).toHaveTextContent('120 euros');
    expect(first).toHaveTextContent('Orchevia found this quote in “Price list”.');
    expect(first).toHaveTextContent('140 euros');
    expect(first).toHaveTextContent('Claude defends it');
    expect(first).toHaveTextContent('Orchevia did not find this quote in the texts.');
    // What they agree with is one click away.
    expect(screen.getByText('It is about this room.')).not.toBeVisible();
    await userEvent.click(screen.getByText('1 point that they agree with'));
    expect(screen.getByText('It is about this room.')).toBeVisible();
  });
});

describe('the decision in Inbox', () => {
  const show = (): MockInstance<Backend['answerQuestions']> => {
    const backend = __setMockBackendForTests();
    vi.spyOn(backend, 'getRunResults').mockResolvedValue([row]);
    vi.spyOn(backend, 'getRunWorkflow').mockResolvedValue(null);
    useAppStore.setState({
      runs: [run],
      activeRuns: [],
      workflows: [],
      refreshRuns: () => Promise.resolve(),
      refreshActiveRuns: () => Promise.resolve(),
    });
    render(<WaitingRuns onOpenRun={() => undefined} />);
    return vi.spyOn(backend, 'answerQuestions');
  };

  it('shows both sides there and sends one choice, by keyboard too', async () => {
    const answer = show().mockResolvedValue(undefined);
    const form = await screen.findByRole('form', { name: 'Your decision' });
    expect(screen.getByText('The list says another price.')).toBeVisible();
    const send = within(form).getByRole('button', { name: 'Send my decision' });
    expect(send).toBeDisabled();
    // Nobody can leave this to an AI.
    expect(screen.queryByText('Let the AI decide')).toBeNull();
    const group = within(form).getByRole('group', { name: 'What counts?' });
    expect(within(group).getAllByRole('radio')).toHaveLength(4);
    const user = userEvent.setup();
    within(group).getAllByRole('radio')[0]?.focus();
    await user.keyboard(' {ArrowDown}');
    expect(
      within(group).getByRole('radio', { name: /Take the correction of Codex/ }),
    ).toBeChecked();
    await user.click(send);
    expect(answer).toHaveBeenCalledWith('run-1', 7, [
      { id: 'secondOpinion', choices: ['Take the correction of Codex'] },
    ]);
  });

  it('takes own words, and says when somebody was faster', async () => {
    const answer = show().mockRejectedValue(
      new Error('These questions were already answered.'),
    );
    const form = await screen.findByRole('form', { name: 'Your decision' });
    const user = userEvent.setup();
    await user.click(
      within(form).getByRole('radio', { name: /Write the answer myself/ }),
    );
    const own = within(form).getByRole('textbox', { name: 'Your answer' });
    // It starts with the answer, to change only what is wrong.
    expect(own).toHaveValue(ANSWER);
    await user.clear(own);
    const send = within(form).getByRole('button', { name: 'Send my decision' });
    expect(send).toBeDisabled();
    await user.type(own, 'It is 140 euros.');
    await user.click(send);
    expect(answer).toHaveBeenCalledWith('run-1', 7, [
      { id: 'secondOpinion', text: 'It is 140 euros.' },
    ]);
    expect(
      await within(form).findByText('These questions were already answered.'),
    ).toBeVisible();
    expect(send).toBeEnabled();
  });

  it('keeps own words when the page is left before they are sent', async () => {
    const answer = show().mockResolvedValue(undefined);
    const user = userEvent.setup();
    const mine = (): Promise<HTMLElement> =>
      screen.findByRole('radio', { name: /Write the answer myself/ });
    await user.click(await mine());
    const own = screen.getByRole('textbox', { name: 'Your answer' });
    await user.clear(own);
    await user.type(own, 'It is 140 euros.');
    cleanup();

    render(<WaitingRuns onOpenRun={() => undefined} />);
    expect(await mine()).toBeChecked();
    expect(screen.getByRole('textbox', { name: 'Your answer' })).toHaveValue(
      'It is 140 euros.',
    );
    await user.click(screen.getByRole('button', { name: 'Send my decision' }));
    await waitFor(() => expect(answer).toHaveBeenCalledOnce());
    cleanup();
    render(<WaitingRuns onOpenRun={() => undefined} />);
    expect(await mine()).not.toBeChecked();
  });

  it('leaves other questions to the page of the run', async () => {
    const other: StoredNodeResult = {
      ...row,
      structuredJson: JSON.stringify({
        questions: { round: 1, items: [{ id: 'who', question: 'Who reads it?' }] },
      }),
    };
    const backend = __setMockBackendForTests();
    vi.spyOn(backend, 'getRunResults').mockResolvedValue([other]);
    vi.spyOn(backend, 'getRunWorkflow').mockResolvedValue(null);
    useAppStore.setState({ runs: [run], activeRuns: [], workflows: [] });
    const open = vi.fn();
    render(<WaitingRuns onOpenRun={open} />);
    expect(screen.getByText(/An AI has a question for you/)).toBeVisible();
    await waitFor(() => expect(screen.queryByRole('form')).toBeNull());
    await userEvent.click(screen.getByRole('button', { name: 'Open run' }));
    expect(open).toHaveBeenCalledWith('run-1');
  });
});

describe('the setting of a step', () => {
  let setting: SecondOpinion | undefined;
  function Panel(): React.JSX.Element {
    const [now, setNow] = useState<SecondOpinion | undefined>(setting);
    setting = now;
    const node: WorkflowNode = {
      id: 'write',
      type: 'agent',
      position: { x: 0, y: 0 },
      config: {
        agentProfileId: 'claude',
        ...(now !== undefined && { secondOpinion: now }),
      },
    };
    return <SecondOpinionEditor node={node} privacy={EVERYTHING} onChange={setNow} />;
  }
  const have = (...ids: ('claude' | 'codex' | 'twin')[]): void => {
    __setMockBackendForTests();
    useAppStore.setState({
      profiles: ids.map((id) => ({
        ...createDefaultProfile(id === 'codex' ? 'codex' : 'claude'),
        id,
        name: id === 'twin' ? 'Second Claude' : id === 'codex' ? 'Codex' : 'Claude',
      })),
      tools: ['claude', 'codex'].map((id) => ({ id, displayName: id, installed: true })),
    });
    setting = undefined;
  };
  const box = (): HTMLElement =>
    screen.getByRole('checkbox', { name: /Let another AI check the answer/ });

  it('suggests the AI of another provider and keeps only what is not usual', async () => {
    have('claude', 'twin', 'codex');
    render(<Panel />);
    const user = userEvent.setup();
    await user.click(box());
    expect(setting).toEqual({ by: ['codex'] });
    expect(screen.getByText('This asks AIs up to 3 times more each time.')).toBeVisible();
    await user.click(screen.getByRole('button', { name: '+ Add another AI' }));
    expect(setting).toEqual({ by: ['codex', 'twin'] });
    expect(screen.getByText(/Second Claude uses the same model as/)).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Remove Second Claude' }));
    const left = screen.getByRole('combobox', { name: 'When they still do not agree' });
    await user.selectOptions(left, 'Go on and note it');
    expect(setting).toEqual({ by: ['codex'], whenOpen: 'goOn' });
    await user.selectOptions(left, 'Ask me');
    await user.click(screen.getByText('More'));
    const rounds = screen.getByRole('combobox', { name: /How often the first AI/ });
    await user.selectOptions(rounds, 'Twice');
    expect(setting).toEqual({ by: ['codex'], rounds: 2 });
    await user.click(box());
    expect(setting).toBeUndefined();
  });

  it('says in one sentence what is missing with only one AI', () => {
    have('claude');
    render(<Panel />);
    expect(box()).toBeDisabled();
    expect(screen.getByText(/For this you need a second AI/)).toBeVisible();
  });

  it('names an AI that is not there any more, and lets the person choose another', async () => {
    have('claude', 'codex');
    setting = { by: ['gone'] };
    render(<Panel />);
    expect(screen.getByText(/This AI is not there any more/)).toBeVisible();
    await userEvent.selectOptions(
      screen.getByRole('combobox', { name: 'The AI that checks' }),
      'codex',
    );
    expect(setting).toEqual({ by: ['codex'] });
    expect(screen.queryByText(/not there any more/)).toBeNull();
  });
});

describe('the page of the run', () => {
  const show = async (
    rows: StoredNodeResult[],
    status: StoredRun['status'],
  ): Promise<void> => {
    const backend = __setMockBackendForTests();
    const ended: StoredRun = { ...run, status };
    if (status !== 'paused') delete ended.execution;
    vi.spyOn(backend, 'listRuns').mockResolvedValue([ended]);
    vi.spyOn(backend, 'getRunResults').mockResolvedValue(rows);
    useAppStore.setState({
      runs: [ended],
      activeRunId: run.id,
      runResults: { [run.id]: rows },
      workflows: [],
      profiles: [],
    });
    render(<RunsView />);
    await screen.findByRole('button', { name: 'Show on the map' });
    await waitFor(() => expect(document.querySelector('.opinions')).not.toBeNull());
  };
  const part = (id: number, status: string, about: object): StoredNodeResult => ({
    ...row,
    id,
    status,
    structuredJson: JSON.stringify(about),
  });
  const answered = part(8, ANSWERED, {
    questionsResultId: 7,
    answers: [{ id: 'choice', options: [0] }],
  });

  it('shows what the AIs said once, with the decision, when it is over', async () => {
    const result = part(9, 'succeeded', {
      notDispatched: true,
      secondOpinion: { ...opinions, decided: { chosen: 'keep' }, part: 'result' },
    });
    await show([row, answered, result], 'succeeded');
    expect(document.querySelectorAll('.opinions')).toHaveLength(1);
    expect(document.querySelector('.opinions-first')).toHaveTextContent(
      /Codex disagrees with this answer\..*You kept/,
    );
  });

  it('still shows it when the run was stopped after the decision', async () => {
    await show([row, answered], 'cancelled');
    expect(document.querySelectorAll('.opinions')).toHaveLength(1);
  });
});
