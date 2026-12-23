// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getBackend } from '../lib/backend';
import type { Workflow, WorkflowNode } from '../lib/workflow';
import { WebStepEditor } from './PlainStepEditors';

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
    const place = await screen.findByLabelText('Place');
    expect(kept.node.config.http?.from?.missing).toEqual(['Place']);
    expect(screen.queryByLabelText('Web address')).toBeNull();
    fireEvent.change(place, { target: { value: 'New York' } });
    expect(kept.node.config.http?.url).toBe(
      'https://weather.example.com/v1/forecast/New%20York',
    );
    expect(kept.node.config.http?.from?.missing).toBeUndefined();
    fireEvent.change(screen.getByLabelText('Insert a result or input into Place…'), {
      target: { value: '{{input.town}}' },
    });
    expect(kept.node.config.http?.url).toContain('New%20York{{input.town}}');
  });

  it('opens again with what was saved, and shows the technical request', async () => {
    const form = await getBackend().serviceAction('orchevia:website', 'post /posts');
    const { newRequest } = await import('../lib/services');
    const http = newRequest(form, { url: '' });
    render(<Harness node={{ ...START, config: { http } }} />);
    expect((await screen.findByLabelText<HTMLSelectElement>('Status')).value).toBe(
      'draft',
    );
    expect(screen.getByText(/You find the key in the settings/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Site'), {
      target: { value: 'www.example.com' },
    });
    // The field keeps what is typed; the request gets the whole address.
    expect(screen.getByLabelText<HTMLInputElement>('Site').value).toBe('www.example.com');
    expect(kept.node.config.http?.url).toBe('https://www.example.com/api/posts');
    fireEvent.click(screen.getByRole('button', { name: 'Try without a key' }));
    expect(kept.node.config.http?.auth).toBeUndefined();
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Hello' } });
    expect(kept.node.config.http?.auth).toBeUndefined();
    fireEvent.click(screen.getByRole('button', { name: 'Show the technical request' }));
    await waitFor(() => expect(screen.getByLabelText('Web address')).toBeTruthy());
    expect(kept.node.config.http?.from).toBeUndefined();
    expect(kept.node.config.http?.method).toBe('post');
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
