import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { __setMockBackendForTests } from '../lib/backend';
import type { PendingQuestions } from '../lib/questions';
import { AskedQuestions, QuestionsPanel } from './StepQuestions';

const pending: PendingQuestions = {
  nodeId: 'write',
  resultId: 7,
  earlier: [],
  mayHaveActed: false,
  round: {
    round: 1,
    intro: 'I read the brief.',
    items: [
      {
        id: 'audience',
        header: 'Audience',
        question: 'Who will read this?',
        options: [
          { label: 'Developers', description: 'Technical detail is welcome' },
          { label: 'Executives' },
        ],
      },
      {
        id: 'channels',
        header: 'Channels',
        question: 'Where will it be published?',
        options: [{ label: 'Blog' }, { label: 'Newsletter' }, { label: 'LinkedIn' }],
        multiSelect: true,
      },
      { id: 'avoid', question: 'Any words to avoid?' },
    ],
  },
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe('QuestionsPanel', () => {
  it('says when the step may have done something before it asked', () => {
    const panel = (mayHaveActed: boolean): React.JSX.Element => (
      <QuestionsPanel
        runId="run-1"
        pending={{ ...pending, mayHaveActed }}
        stepName="Book the room"
        allowed={null}
        onAnswered={vi.fn()}
      />
    );
    const says = /may have sent or changed something already, and your answer starts it/;
    const { rerender } = render(panel(true));
    expect(screen.getByText(says)).toBeInTheDocument();
    rerender(panel(false));
    expect(screen.queryByText(says)).not.toBeInTheDocument();
  });

  it('answers one question at a time, reviews, then sends', async () => {
    const backend = __setMockBackendForTests();
    const answer = vi.spyOn(backend, 'answerQuestions').mockResolvedValue(undefined);
    const onAnswered = vi.fn();
    const user = userEvent.setup();
    render(
      <QuestionsPanel
        runId="run-1"
        pending={pending}
        stepName="Write post"
        allowed={3}
        onAnswered={onAnswered}
      />,
    );
    const panel = screen.getByRole('region', { name: 'Questions from Write post' });
    expect(
      within(panel).getByRole('heading', { name: 'Write post has 3 questions for you' }),
    ).toBeInTheDocument();
    expect(within(panel).getByText(/Round 1 of 3/)).toBeInTheDocument();
    expect(within(panel).getByText('I read the brief.')).toBeInTheDocument();

    // One choice: a radio group with descriptions.
    const first = within(panel).getByRole('radiogroup', { name: 'Who will read this?' });
    expect(within(first).getByText('Technical detail is welcome')).toBeInTheDocument();
    await user.click(within(first).getByRole('radio', { name: /Executives/ }));
    await user.click(within(panel).getByRole('button', { name: 'Next' }));

    // Several choices: keys pick them, typed detail goes with them.
    const second = within(panel).getByRole('group', {
      name: 'Where will it be published?',
    });
    await user.keyboard('{1}{3}');
    expect(within(second).getByRole('checkbox', { name: /Blog/ })).toBeChecked();
    expect(within(second).getByRole('checkbox', { name: /LinkedIn/ })).toBeChecked();
    await user.type(
      within(panel).getByLabelText('Something else, or more detail (optional)'),
      'and our forum',
    );
    await user.click(within(panel).getByRole('button', { name: 'Next' }));

    // A question without options takes typed text; this one is left to the AI.
    expect(within(panel).getByLabelText('Your answer')).toBeInTheDocument();
    await user.click(within(panel).getByRole('button', { name: 'Let the AI decide' }));

    const review = within(panel).getByRole('group', { name: 'Review your answers' });
    expect(within(review).getByText(/2 of 3 answered/)).toBeInTheDocument();
    expect(within(panel).getByText('Executives')).toBeInTheDocument();
    expect(within(panel).getByText('Blog, LinkedIn — and our forum')).toBeInTheDocument();
    expect(within(panel).getByText('The AI decides')).toBeInTheDocument();
    await user.click(within(panel).getByRole('button', { name: 'Send answers' }));
    expect(answer).toHaveBeenCalledWith('run-1', 7, [
      { id: 'audience', choices: ['Executives'] },
      { id: 'channels', choices: ['Blog', 'LinkedIn'], text: 'and our forum' },
      { id: 'avoid' },
    ]);
    expect(onAnswered).toHaveBeenCalled();
  });

  it('keeps the answers when another run is looked at, until they are sent', async () => {
    const backend = __setMockBackendForTests();
    vi.spyOn(backend, 'answerQuestions').mockResolvedValue(undefined);
    const user = userEvent.setup();
    const open = (runId = 'run-1'): (() => void) =>
      render(
        <QuestionsPanel
          key={runId}
          runId={runId}
          pending={pending}
          stepName="Write post"
          allowed={null}
          onAnswered={vi.fn()}
        />,
      ).unmount;
    const typed = (): HTMLElement =>
      screen.getByLabelText('Something else, or more detail (optional)');
    const leave = open();
    await user.click(screen.getByRole('radio', { name: /Executives/ }));
    await user.type(typed(), 'mostly in Belgium');
    leave();

    // The same question of another run has its own answers.
    const leaveOther = open('run-2');
    expect(typed()).toHaveValue('');
    leaveOther();

    const leaveAgain = open();
    expect(screen.getByRole('radio', { name: /Executives/ })).toBeChecked();
    expect(typed()).toHaveValue('mostly in Belgium');
    await user.click(screen.getByRole('button', { name: /Review & send/ }));
    await user.click(screen.getByRole('button', { name: 'Send answers' }));
    leaveAgain();
    open();
    expect(typed()).toHaveValue('');
  });

  it('goes back to change an answer and shows what the run refused', async () => {
    const backend = __setMockBackendForTests();
    vi.spyOn(backend, 'answerQuestions').mockRejectedValue(
      new Error('This run is no longer waiting for answers.'),
    );
    const onAnswered = vi.fn();
    const user = userEvent.setup();
    render(
      <QuestionsPanel
        runId="run-1"
        pending={pending}
        stepName="Write post"
        allowed={null}
        onAnswered={onAnswered}
      />,
    );
    await user.click(screen.getByRole('button', { name: /Review & send/ }));
    expect(screen.getByText(/Nothing answered yet/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Change Audience' }));
    await user.click(screen.getByRole('radio', { name: /Developers/ }));
    await user.click(screen.getByRole('button', { name: /Review & send/ }));
    expect(screen.getByText('Developers')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Send answers' }));
    expect(
      await screen.findByText('This run is no longer waiting for answers.'),
    ).toBeInTheDocument();
    expect(onAnswered).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Send answers' })).toBeEnabled();
  });
});

describe('AskedQuestions', () => {
  it('lists the questions and, once answered, the answers', () => {
    const { rerender } = render(<AskedQuestions round={pending.round} answers={null} />);
    expect(screen.getByText('Developers · Executives')).toBeInTheDocument();
    rerender(
      <AskedQuestions
        round={pending.round}
        answers={[{ id: 'audience', choices: ['Developers'] }, { id: 'channels' }]}
      />,
    );
    expect(screen.getByText('Developers')).toBeInTheDocument();
    expect(screen.getAllByText('Left to the AI')).toHaveLength(2);
  });
});
