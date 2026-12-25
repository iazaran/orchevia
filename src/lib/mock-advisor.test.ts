import { beforeEach, expect, it } from 'vitest';
import type { Place } from './advisor';
import { evidenceText } from './advisor-text';
import { __setMockBackendForTests } from './backend';
import { createEmptyWorkflow } from './workflow';

let backend: ReturnType<typeof __setMockBackendForTests>;
beforeEach(() => {
  backend = __setMockBackendForTests();
});
const FOLDER: Place = { source: 'folder', path: '/home/demo/Documents' };

it('refuses a place that cannot be right, and keeps nothing of it', async () => {
  const wrong: [Place, RegExp][] = [
    [{ source: 'folder', path: 'Documents' }, /full path/],
    [{ source: 'table', path: '/home/demo/orders.xlsx' }, /\.csv or \.tsv/],
    [{ source: 'process', title: ' ', steps: [{ text: 'Read', by: 'ai' }] }, /name/],
    [{ source: 'process', title: 'Orders', steps: [] }, /at least one step/],
  ];
  for (const [place, message] of wrong)
    await expect(backend.lookWithAdvisor(place, true)).rejects.toThrow(message);
  const { tasks, looks } = await backend.getAdvice();
  expect([tasks, looks]).toEqual([[], []]);
});

it('keeps the list of evidence only when the person wants it', async () => {
  const first = await backend.lookWithAdvisor(FOLDER, false);
  const id = first.state.tasks[0]?.id ?? '';
  // It is shown once, and not kept.
  expect(first.evidence[id]?.length).toBeGreaterThan(2);
  expect(await backend.advisorEvidence(id)).toEqual([]);
  await backend.lookWithAdvisor(FOLDER, true);
  expect(await backend.advisorEvidence(id)).toEqual(first.evidence[id]);
  // The newest wish counts.
  await backend.lookWithAdvisor(FOLDER, false);
  expect(await backend.advisorEvidence(id)).toEqual([]);
});

it('looks at the same place again without losing an answer', async () => {
  const { state } = await backend.lookWithAdvisor(FOLDER, false);
  const id = state.tasks[0]?.id ?? '';
  await backend.changeAdvice({ kind: 'answers', task: id, answers: { minutes: 20 } });
  const again = await backend.lookWithAdvisor(FOLDER, false);
  expect(again.state.looks).toHaveLength(1);
  expect(again.state.tasks).toHaveLength(state.tasks.length);
  expect(again.state.tasks.find((task) => task.id === id)?.answers.minutes).toBe(20);
});

it('refuses a change of work or of a workflow that is gone', async () => {
  const { state } = await backend.lookWithAdvisor(FOLDER, false);
  const id = state.tasks[0]?.id ?? '';
  await expect(
    backend.changeAdvice({ kind: 'follow', task: id, workflowId: 'gone' }),
  ).rejects.toThrow('This workflow is not there any more.');
  const { id: workflowId } = await backend.saveWorkflow(createEmptyWorkflow('Invoices'));
  const next = await backend.changeAdvice({ kind: 'follow', task: id, workflowId });
  expect(next.tasks.find((task) => task.id === id)?.followed?.workflowId).toBe(
    workflowId,
  );
  await backend.changeAdvice({ kind: 'remove', task: id });
  await expect(
    backend.changeAdvice({ kind: 'answers', task: id, answers: {} }),
  ).rejects.toThrow('This work is not in the list any more.');
});

it('names the weekday that its own list shows', async () => {
  const DAYS = [
    'Sunday',
    'Monday',
    'Tuesday',
    'Wednesday',
    'Thursday',
    'Friday',
    'Saturday',
  ];
  const mail: Place = {
    source: 'mail',
    mailbox: { host: 'imap.example.com', user: 'me@example.com', key: 'mail' },
    sent: 'Sent',
  };
  let checked = 0;
  for (const place of [FOLDER, mail]) {
    const { state, evidence } = await backend.lookWithAdvisor(place, false);
    // The state also holds what the look before found.
    for (const [id, lines] of Object.entries(evidence)) {
      const task = state.tasks.find((one) => one.id === id);
      if (!task) throw new Error(`${id} is not in the list`);
      const said = evidenceText(task).join(' ');
      const named = DAYS.filter((day) => said.includes(day));
      expect(lines).toHaveLength(task.seen?.count ?? 0);
      const days = new Set(
        lines.map(({ at }) => DAYS[new Date(`${at.slice(0, 10)}T12:00`).getDay()]),
      );
      if (named.length === 0) expect(days.size).toBeGreaterThan(1);
      else expect([...days]).toEqual(named);
      checked += named.length;
    }
  }
  expect(checked).toBe(2);
});
