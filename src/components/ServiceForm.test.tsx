// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getBackend, type Backend } from '../lib/backend';
import { newRequest } from '../lib/services';
import type { Workflow, WorkflowNode } from '../lib/workflow';
import { WebStepEditor } from './PlainStepEditors';
import { ServicePicker } from './ServicePicker';

const START: WorkflowNode = {
  id: 'web',
  type: 'http',
  position: { x: 0, y: 0 },
  config: {},
};
const kept = { node: START };

function Harness({ node: first = START }: { node?: WorkflowNode }): React.JSX.Element {
  const [node, setNode] = useState(first);
  const workflow = {
    id: 'wf',
    name: 'Test',
    inputs: [{ name: 'town', type: 'string' }],
    nodes: [node],
    edges: [],
  } as unknown as Workflow;
  return (
    <WebStepEditor
      workflow={workflow}
      node={node}
      onChange={(config) => {
        kept.node = { ...node, config };
        setNode(kept.node);
      }}
    />
  );
}

/** An editor whose step can go back to how it was. */
function Undo({ node }: { node: WorkflowNode }): React.JSX.Element {
  const [now, setNow] = useState(node);
  const workflow = { id: 'wf', name: 'Test', nodes: [now], edges: [] };
  return (
    <>
      <button type="button" onClick={() => setNow(node)}>
        Undo
      </button>
      <WebStepEditor
        workflow={workflow as unknown as Workflow}
        node={now}
        onChange={(config) => setNow({ ...now, config })}
      />
    </>
  );
}

const pick = async (service: string, action: string): Promise<void> => {
  fireEvent.click(screen.getByRole('button', { name: 'Find a service by name' }));
  fireEvent.change(await screen.findByLabelText('Which service?'), {
    target: { value: service },
  });
  fireEvent.click(await screen.findByRole('button', { name: new RegExp(`^${service}`) }));
  fireEvent.click(await screen.findByRole('button', { name: new RegExp(action) }));
};

describe('a service by name', () => {
  beforeEach(() => localStorage.clear());
  afterEach(cleanup);

  it('turns into a form, and the form into a request', async () => {
    render(<Harness />);
    await pick('Weather', 'Get the weather forecast');
    expect(await screen.findByLabelText('Latitude')).toBeTruthy();
    expect(kept.node.config.http?.from?.missing).toEqual(['Latitude', 'Longitude']);
    expect(screen.queryByLabelText('Web address')).toBeNull();
    // Nobody knows these numbers, so a name is enough.
    fireEvent.change(screen.getByLabelText('Which place?'), {
      target: { value: 'Berlin' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Look it up' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Berlin, Germany' }));
    expect(kept.node.config.http?.query?.slice(0, 2)).toEqual([
      { name: 'latitude', value: '52.52' },
      { name: 'longitude', value: '13.41' },
    ]);
    expect(kept.node.config.http?.from?.missing).toBeUndefined();
    fireEvent.change(screen.getByLabelText('Insert a result or input into Latitude…'), {
      target: { value: '{{input.town}}' },
    });
    // Neither a number nor a result: it stays in the field, and the step waits.
    expect(kept.node.config.http?.from?.unfinished).toEqual({
      'query\nlatitude': '52.52{{input.town}}',
    });
    expect(kept.node.config.http?.from?.missing).toEqual(['Latitude']);
  });

  const post = async (): Promise<WorkflowNode> => {
    const form = await getBackend().serviceAction(
      'orchevia:wordpress',
      'POST /posts',
      true,
    );
    if (form === null) throw new Error('no form');
    return { ...START, config: { http: newRequest(form, { url: '' }) } };
  };

  it('opens again with what was saved, and shows the technical request', async () => {
    render(<Harness node={await post()} />);
    expect((await screen.findByLabelText<HTMLSelectElement>('Status')).value).toBe(
      'draft',
    );
    fireEvent.change(screen.getByLabelText('Site'), {
      target: { value: 'www.example.com' },
    });
    // The field keeps what is typed; the request gets the whole address.
    expect(screen.getByLabelText<HTMLInputElement>('Site').value).toBe('www.example.com');
    expect(kept.node.config.http?.url).toBe(
      'https://www.example.com/wp-json/wp/v2/posts',
    );
    expect(screen.getByText(/Your key goes to/).textContent).toContain('www.example.com');
    fireEvent.click(screen.getByRole('button', { name: 'Try without a key' }));
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Hello' } });
    expect(kept.node.config.http?.auth).toBeUndefined();

    // Looking at the request changes nothing; editing it ends the form.
    fireEvent.click(screen.getByRole('button', { name: 'Show the technical request' }));
    expect(screen.getByLabelText('Web address')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Back to the form' }));
    expect((await screen.findByLabelText<HTMLInputElement>('Title')).value).toBe('Hello');
    fireEvent.click(screen.getByRole('button', { name: 'Show the technical request' }));
    fireEvent.change(screen.getByLabelText('Web address'), {
      target: { value: 'https://www.example.com/other' },
    });
    expect(kept.node.config.http?.from).toBeUndefined();
    expect(kept.node.config.http?.method).toBe('post');
  });

  it('shows the saved request again after an undo', async () => {
    const node = await post();
    const view = render(<Undo node={node} />);
    fireEvent.change(await screen.findByLabelText('Title'), {
      target: { value: 'Typed' },
    });
    fireEvent.click(view.getByRole('button', { name: 'Undo' }));
    expect(screen.getByLabelText<HTMLInputElement>('Title').value).toBe('');
  });

  it('does not read an unknown description by itself', async () => {
    const node = await post();
    const http = node.config.http;
    if (http?.from === undefined) throw new Error('no form');
    const from = { ...http.from, source: 'https://unknown.example/openapi.json' };
    render(<Harness node={{ ...node, config: { http: { ...http, from } } }} />);
    expect((await screen.findByText(/described at/)).textContent).toContain(
      'unknown.example',
    );
    expect(screen.getByRole('button', { name: 'Read it now' })).toBeTruthy();
  });

  it('shows only the places of the last search', async () => {
    render(<Harness />);
    await pick('Weather', 'Get the weather forecast');
    const name = await screen.findByLabelText('Which place?');
    const late: ((text: string) => void)[] = [];
    const search = vi.spyOn(getBackend(), 'tryWebRequest').mockImplementation(
      () =>
        new Promise((done) => {
          late.push((text) =>
            done({ text } as Awaited<ReturnType<Backend['tryWebRequest']>>),
          );
        }),
    );
    const answer = (town: string): string =>
      JSON.stringify({ results: [{ name: town, latitude: 1, longitude: 2 }] });
    fireEvent.change(name, { target: { value: 'Rome' } });
    fireEvent.keyDown(name, { key: 'Enter' });
    // Another Enter waits for the answer.
    fireEvent.keyDown(name, { key: 'Enter' });
    expect(late).toHaveLength(1);
    fireEvent.change(name, { target: { value: 'Oslo' } });
    fireEvent.click(screen.getByRole('button', { name: 'Look it up' }));
    late[1]?.(answer('Oslo'));
    expect(await screen.findByRole('button', { name: 'Oslo' })).toBeTruthy();
    late[0]?.(answer('Rome'));
    await Promise.resolve();
    expect(screen.queryByRole('button', { name: 'Rome' })).toBeNull();
    fireEvent.change(name, { target: { value: 'Osl' } });
    expect(screen.queryByRole('button', { name: 'Oslo' })).toBeNull();
    search.mockRestore();
  });

  it('can choose again after keeping what the step did', async () => {
    const choices: ((ok: boolean) => void)[] = [];
    render(
      <ServicePicker
        onClose={vi.fn()}
        onPick={() => new Promise<void>((done) => choices.push(() => done()))}
      />,
    );
    fireEvent.change(await screen.findByLabelText('Which service?'), {
      target: { value: 'Weather' },
    });
    fireEvent.click(await screen.findByRole('button', { name: /^Weather/ }));
    const action = await screen.findByRole('button', { name: /Get the weather/ });
    fireEvent.click(action);
    await waitFor(() => expect(choices).toHaveLength(1));
    expect(action).toBeDisabled();
    choices[0]?.(false);
    await waitFor(() => expect(action).toBeEnabled());
  });

  it('says when nothing has this name', async () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Find a service by name' }));
    fireEvent.change(await screen.findByLabelText('Which service?'), {
      target: { value: 'nothing here' },
    });
    expect(await screen.findByText(/Nothing has this name/)).toBeTruthy();
  });
});
