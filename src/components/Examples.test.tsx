import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { act } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createDefaultProfile } from '../lib/agents';
import { __setMockBackendForTests, getBackend } from '../lib/backend';
import { withText, type Trial } from '../lib/examples';
import { useQuietTest } from '../lib/useTrial';
import type { StoredWorkflow, Workflow } from '../lib/workflow';
import { useAppStore } from '../store';
import { ExamplesPanel, ProposalTest } from './Examples';
import { RunMore } from './RunActions';

const at = { x: 0, y: 0 };
const flow = (profile: string, message = '{{node.think.output}}'): Workflow => ({
  schemaVersion: 6,
  id: 'greet',
  name: 'Greet',
  inputs: [{ name: 'guest', required: true }],
  nodes: [
    { id: 'start', type: 'start', position: at, config: {} },
    {
      id: 'think',
      type: 'agent',
      label: 'Think',
      position: at,
      config: { agentProfileId: profile, prompt: 'Greet {{input.guest}}' },
    },
    {
      id: 'tell',
      type: 'message',
      label: 'Tell',
      position: at,
      config: { message, sendTo: 'inbox' },
    },
    { id: 'end', type: 'end', position: at, config: {} },
  ],
  edges: [
    { id: 'a', source: 'start', target: 'think' },
    { id: 'b', source: 'think', target: 'tell' },
    { id: 'c', source: 'tell', target: 'end' },
  ],
});

let profile = '';
let runId = '';

const saved = async (workflow: Workflow): Promise<StoredWorkflow> => {
  await getBackend().saveWorkflow(workflow);
  const list = await getBackend().listWorkflows();
  act(() => useAppStore.setState({ workflows: list }));
  const found = list.find((one) => one.id === 'greet');
  if (found === undefined) throw new Error('not saved');
  return found;
};

beforeEach(async () => {
  localStorage.clear();
  __setMockBackendForTests();
  const backend = getBackend();
  profile = (await backend.saveAgentProfile(createDefaultProfile('claude'))).id;
  await useAppStore.getState().refreshProfiles();
  await saved(flow(profile));
  runId = (await backend.runWorkflow('greet', { guest: 'Noor' })).runId;
  await vi.waitFor(
    async () => expect((await backend.getRun(runId))?.status).toBe('succeeded'),
    { timeout: 10_000 },
  );
});

const panel = (workflow: StoredWorkflow, warning: Trial | null = null): void => {
  render(
    <ExamplesPanel
      workflow={workflow}
      warning={warning}
      onSettled={vi.fn()}
      onUse={async (changed) => {
        await getBackend().saveWorkflow(changed);
        return true;
      }}
      onClose={vi.fn()}
    />,
  );
};
const click = (name: string | RegExp): void => {
  fireEvent.click(screen.getByRole('button', { name }));
};

describe('examples', () => {
  it('keeps a past run, tests a change on it and accepts the new result', async () => {
    panel(await saved(flow(profile, '{{node.think.output}} Bye.')));
    fireEvent.click(
      await screen.findByRole('button', { name: 'Keep “Noor” as an example' }),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Test on 1 example' }));
    const result = await screen.findByRole('region', { name: 'Result of the test' });
    expect(await within(result).findByText('1 different')).toBeInTheDocument();
    expect(within(result).getAllByText(/ Bye\.$/).length).toBeGreaterThan(0);
    expect(within(result).queryByText(/not the same before/)).not.toBeInTheDocument();
    click('The new one is right');
    await waitFor(() =>
      expect(
        screen.queryByRole('button', { name: 'The new one is right' }),
      ).not.toBeInTheDocument(),
    );
    click('Test on 1 example');
    expect(await screen.findByText('1 same')).toBeInTheDocument();
  });

  it('asks an AI anew only after it said who gets the texts', async () => {
    await getBackend().keepExample(runId);
    const next = flow(profile);
    const think = next.nodes[1];
    if (think !== undefined) think.config.prompt = 'Greet {{input.guest}} warmly';
    panel(await saved(next));
    fireEvent.click(await screen.findByRole('button', { name: 'Test on 1 example' }));
    expect(await screen.findByText('1 not tested')).toBeInTheDocument();
    expect(await screen.findByText(/Claude/, { selector: 'strong' })).toBeInTheDocument();
    expect(screen.getByText('Up to 1 AI attempt')).toBeInTheDocument();
    click('Ask the AI for it');
    expect(await screen.findByText(/Done anew: “Think”/)).toBeInTheDocument();
    expect(screen.queryByText('1 not tested')).not.toBeInTheDocument();
  });

  it('says yes only for the steps that it shows', async () => {
    const example = await getBackend().keepExample(runId);
    const next = flow(profile);
    const think = next.nodes[1];
    if (think !== undefined) think.config.prompt = 'Greet {{input.guest}} warmly';
    next.nodes.push({
      id: 'page',
      type: 'http',
      label: 'Open the page',
      position: at,
      config: { http: { url: 'https://example.com/hours' } },
    });
    next.edges.push({ id: 'd', source: 'start', target: 'page' });
    panel(await saved(next));
    fireEvent.click(await screen.findByRole('button', { name: 'Test on 1 example' }));
    expect(await screen.findByText('“Open the page”')).toBeInTheDocument();
    const allow = vi.spyOn(getBackend(), 'allowTrial');
    click('Read them now');
    await waitFor(() =>
      expect(allow).toHaveBeenLastCalledWith(expect.any(String), {
        ask: false,
        read: true,
        steps: { [example.id]: ['page'] },
      }),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Ask the AI for it' }));
    await waitFor(() =>
      expect(allow).toHaveBeenLastCalledWith(expect.any(String), {
        ask: true,
        read: false,
        steps: { [example.id]: ['think'] },
        // With its settings, as the window shows it.
        ais: { [profile]: expect.any(String) as string },
      }),
    );
    expect(await screen.findByText(/Done anew: /)).toBeInTheDocument();
  });

  it('needs a new yes when the settings of the AI changed after it was shown', async () => {
    const backend = getBackend();
    await backend.keepExample(runId);
    const next = flow(profile);
    const think = next.nodes[1];
    if (think !== undefined) think.config.prompt = 'Greet {{input.guest}} warmly';
    panel(await saved(next));
    fireEvent.click(await screen.findByRole('button', { name: 'Test on 1 example' }));
    const ask = await screen.findByRole('button', { name: 'Ask the AI for it' });
    // Another window lets it use another service meanwhile.
    await backend.saveAgentProfile({ ...createDefaultProfile('codex'), id: profile });
    fireEvent.click(ask);
    expect(
      await screen.findByText(/The settings of the AI changed after your yes/),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Done anew: /)).not.toBeInTheDocument();
    // The window shows who gets the texts now, before the next yes.
    expect(await screen.findByText(/Codex/, { selector: 'strong' })).toBeInTheDocument();
    click('Ask the AI for it');
    expect(await screen.findByText(/Done anew: “Think”/)).toBeInTheDocument();
  });

  it('offers no yes while nobody can tell how the AIs are set', async () => {
    const backend = getBackend();
    const example = await backend.keepExample(runId);
    const next = flow(profile);
    const think = next.nodes[1];
    if (think !== undefined) think.config.prompt = 'Greet {{input.guest}} warmly';
    const marks = vi.spyOn(backend, 'aiMarks').mockRejectedValue(new Error('offline'));
    await useAppStore.getState().refreshProfiles();
    panel(await saved(next));
    fireEvent.click(await screen.findByRole('button', { name: 'Test on 1 example' }));
    const why = /could not read the settings of your AIs/;
    expect(await screen.findByText(why)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Ask the AI/ })).toBeNull();
    // Still nothing, so there is still no yes.
    click('Try again');
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Try again' })).toBeEnabled(),
    );
    expect(screen.queryByRole('button', { name: /^Ask the AI/ })).toBeNull();
    marks.mockRestore();
    click('Try again');
    const allow = vi.spyOn(backend, 'allowTrial');
    fireEvent.click(await screen.findByRole('button', { name: 'Ask the AI for it' }));
    expect(screen.queryByText(why)).toBeNull();
    await waitFor(() => expect(allow).toHaveBeenCalledOnce());
    expect(allow.mock.calls[0]?.[1]).toEqual({
      ask: true,
      read: false,
      steps: { [example.id]: ['think'] },
      ais: await backend.aiMarks(),
    });
  });

  it('starts no comparison while nobody can tell how the AIs are set', async () => {
    const backend = getBackend();
    await backend.saveAgentProfile({ ...createDefaultProfile('codex'), name: 'Second' });
    await backend.keepExample(runId);
    const marks = vi.spyOn(backend, 'aiMarks').mockRejectedValue(new Error('offline'));
    await useAppStore.getState().refreshProfiles();
    panel(await saved(flow(profile)));
    fireEvent.click(await screen.findByRole('button', { name: 'Compare AIs' }));
    const box = screen.getByRole('dialog', { name: 'Compare AIs' });
    fireEvent.click(within(box).getByRole('checkbox', { name: /^Second/ }));
    const start = within(box).getByRole('button', { name: 'Compare on 1 example' });
    expect(start).toBeDisabled();
    marks.mockRestore();
    fireEvent.click(within(box).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(start).toBeEnabled());
    expect(within(box).queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  it('says which other AIs can get the texts of a comparison', async () => {
    const backend = getBackend();
    const more = async (name: string): Promise<string> =>
      (await backend.saveAgentProfile({ ...createDefaultProfile('codex'), name })).id;
    const [second] = [await more('Second AI'), await more('Third AI')];
    await useAppStore.getState().refreshProfiles();
    const example = await backend.keepExample(runId);
    const mine = flow(profile);
    mine.nodes.push({
      id: 'check',
      type: 'agent',
      label: 'Check',
      position: at,
      config: { agentProfileId: second, prompt: 'Check {{node.think.output}}' },
    });
    mine.edges = [
      { id: 'a', source: 'start', target: 'think' },
      { id: 'b', source: 'think', target: 'check' },
      { id: 'c', source: 'check', target: 'tell' },
      { id: 'd', source: 'tell', target: 'end' },
    ];
    panel(await saved(mine));
    fireEvent.click(await screen.findByRole('button', { name: 'Compare AIs' }));
    const box = screen.getByRole('dialog', { name: 'Compare AIs' });
    fireEvent.change(within(box).getByLabelText('For which step?'), {
      target: { value: 'think' },
    });
    fireEvent.click(within(box).getByRole('checkbox', { name: /^Third AI/ }));
    expect(within(box).getByText(/These can get your texts, too/)).toHaveTextContent(
      /too: Second AI/,
    );
    expect(within(box).getByText('Up to 2 AI attempts')).toBeInTheDocument();
    const start = vi.spyOn(backend, 'startTrial');
    fireEvent.click(within(box).getByRole('button', { name: 'Compare on 1 example' }));
    await waitFor(() => expect(start).toHaveBeenCalledTimes(2));
    for (const [, , ids, allowed] of start.mock.calls) {
      expect(ids).toEqual([example.id]);
      expect(allowed).toEqual({
        ask: true,
        read: false,
        steps: { [example.id]: ['think', 'check'] },
        ais: await backend.aiMarks(),
      });
    }
  });

  it('compares AIs without their names and changes the step only on a click', async () => {
    const backend = getBackend();
    const other = await backend.saveAgentProfile({
      ...createDefaultProfile('codex'),
      name: 'Second AI',
    });
    await useAppStore.getState().refreshProfiles();
    await backend.keepExample(runId);
    const mine = flow(profile);
    panel(await saved(mine));
    fireEvent.click(await screen.findByRole('button', { name: 'Compare AIs' }));
    const box = screen.getByRole('dialog', { name: 'Compare AIs' });
    const start = within(box).getByRole('button', { name: 'Compare on 1 example' });
    expect(start).toBeDisabled();
    const choice = within(box).getByRole('checkbox', { name: /^Second AI/ });
    expect(within(box).getByText('Your texts go to Codex')).toBeInTheDocument();
    // Nothing leaves this computer when the person does not want it.
    const stay = within(box).getByRole('checkbox', { name: /must stay/ });
    fireEvent.click(stay);
    expect(choice).toBeDisabled();
    fireEvent.click(stay);
    fireEvent.click(choice);
    fireEvent.click(start);
    const judge = await within(box).findByRole('region', {
      name: 'Decide about an answer',
    });
    expect(within(box).queryByText(/Second AI \(Codex/)).not.toBeInTheDocument();
    fireEvent.click(within(judge).getByRole('button', { name: 'As good' }));
    const table = await within(box).findByRole('table');
    expect(within(table).getAllByRole('row')).toHaveLength(3);
    expect(within(table).getByRole('rowheader', { name: /^Second AI/ })).toBeVisible();
    // One example is no reason to change anything.
    expect(within(box).getByText('No reason to change')).toBeInTheDocument();
    const step = async (): Promise<string | undefined> =>
      (await backend.listWorkflows()).find(({ id }) => id === 'greet')?.definition
        .nodes[1]?.config.agentProfileId;
    expect(await step()).toBe(profile);
    fireEvent.click(within(box).getByRole('button', { name: /^Use Second AI/ }));
    expect(await within(box).findByText(/from the next run on/)).toBeInTheDocument();
    expect(await step()).toBe(other.id);
  });

  it('can be renamed, corrected, turned off and deleted', async () => {
    await getBackend().keepExample(runId);
    panel(await saved(flow(profile)));
    fireEvent.click(await screen.findByRole('button', { name: /^Noor/ }));
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'A guest' } });
    fireEvent.change(screen.getByLabelText('The right result'), {
      target: { value: 'Hello Noor' },
    });
    click('Save');
    expect(await screen.findByText('A guest')).toBeInTheDocument();
    const [example] = await getBackend().listExamples('greet');
    expect(example?.expected.text).toBe('Hello Noor');
    fireEvent.click(screen.getByRole('switch', { name: 'Test on “A guest”' }));
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: /^Test on/ })).not.toBeInTheDocument(),
    );
    expect((await getBackend().listExamples('greet'))[0]?.enabled).toBe(false);
  });

  it('forget the values of a table when the text is changed', () => {
    const act = { nodeId: 'a', step: 'Keep', what: 'Keep', text: 'Pine', to: 'x' };
    expect(withText({ ...act, stored: '1 added.' }, 'Oak')).toEqual({
      ...act,
      text: 'Oak',
    });
  });

  it('are kept from the page of a run', async () => {
    const run = await getBackend().getRun(runId);
    if (run === null) throw new Error('no run');
    const said = vi.fn();
    render(<RunMore run={run} onMessage={said} />);
    click('More for this run');
    fireEvent.click(screen.getByRole('menuitem', { name: /^Keep as an example/ }));
    await waitFor(() =>
      expect(said).toHaveBeenCalledWith(
        expect.stringContaining('“Noor” is an example now.'),
      ),
    );
  });

  it('try a proposed change before it is taken', async () => {
    const proposed = flow(profile, 'Dear guest');
    const { rerender } = render(
      <ProposalTest proposed={proposed} current={flow(profile)} />,
    );
    expect(screen.queryByText('Try it on past work first')).not.toBeInTheDocument();
    await getBackend().keepExample(runId);
    const current = { ...flow(profile), id: 'greet' };
    rerender(<ProposalTest key="again" proposed={proposed} current={current} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Test it on 1 example' }));
    expect(await screen.findByText('1 different')).toBeInTheDocument();
  });
});

describe('the quiet test after a change', () => {
  function Editor({ workflow }: { workflow: StoredWorkflow }): React.JSX.Element {
    const { warning, dismiss } = useQuietTest(workflow);
    return warning === null ? (
      <p>Fine</p>
    ) : (
      <button onClick={dismiss}>{String(warning.cases.length)} different</button>
    );
  }

  it('warns when an example that was right comes out differently', async () => {
    await getBackend().keepExample(runId);
    const { rerender } = render(<Editor workflow={await saved(flow(profile))} />);
    const start = vi.spyOn(getBackend(), 'startTrial');
    // A place on the canvas is no change.
    const moved = flow(profile);
    moved.nodes = moved.nodes.map((node) => ({ ...node, position: { x: 5, y: 5 } }));
    rerender(<Editor workflow={await saved(moved)} />);
    rerender(<Editor workflow={await saved(flow(profile, 'Bye'))} />);
    fireEvent.click(
      await screen.findByRole('button', { name: '1 different' }, { timeout: 6000 }),
    );
    expect(start).toHaveBeenCalledTimes(1);
    expect(start.mock.calls[0]?.[3]).toEqual({ ask: false, read: false });
    expect(screen.getByText('Fine')).toBeInTheDocument();
  });
});
