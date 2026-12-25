// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { aiService } from '../lib/ai-services';
import { createDefaultProfile, serviceProfile, type AgentProfile } from '../lib/agents';
import { __setMockBackendForTests, type Backend } from '../lib/backend';
import { useAppStore } from '../store';
import { AiServiceEditor } from './AiServiceFields';

let backend: Backend;
const saved = vi.fn<(profile: AgentProfile) => void>();

beforeEach(() => {
  localStorage.clear();
  backend = __setMockBackendForTests();
  useAppStore.setState({ profiles: [], mcpServers: [] });
  saved.mockReset();
});
afterEach(cleanup);

const open = (id = 'anthropic'): void => {
  const service = aiService(id);
  if (service === undefined) throw new Error('no service');
  render(
    <AiServiceEditor
      initial={serviceProfile(service, [])}
      saving={false}
      onCancel={() => undefined}
      onSave={saved}
    />,
  );
};
const save = (): AgentProfile | undefined => {
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  return saved.mock.lastCall?.[0];
};
const change = (label: string, value: string): void => {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
};

describe('connecting an agent of another system', () => {
  it('shows who the agent is before it can be saved', async () => {
    open('a2a');
    expect(save()).toBeUndefined();
    change('Address', 'https://agents.example.com');
    expect(save()).toBeUndefined();
    expect(screen.getByRole('alert')).toHaveTextContent('Look this agent up first');
    vi.spyOn(backend, 'lookUpAgent').mockResolvedValue({
      name: 'Travel desk',
      about: 'Books trips',
      provider: 'Blue Bay',
      skills: ['Find a trip'],
      signIn: 'key',
      sendsTo: 'api.example.com',
    });
    fireEvent.click(screen.getByRole('button', { name: 'Look it up' }));
    expect(await screen.findByText('Books trips')).toBeInTheDocument();
    expect(screen.getByText('It wants a key. Choose one above.')).toBeInTheDocument();
    expect(screen.getByText('api.example.com')).toBeInTheDocument();
    const profile = save();
    expect(profile).toMatchObject({
      name: 'Travel desk',
      connection: {
        service: 'a2a',
        address: 'https://agents.example.com',
        sendsTo: 'api.example.com',
      },
    });
    // Only the steps that name it use it, and nobody holds it to answering.
    expect(profile?.role).toBeUndefined();
    expect(profile?.connection?.answersOnly).toBeUndefined();

    // Another address is another agent.
    change('Address', 'https://other.example.com');
    expect(screen.queryByText('Books trips')).toBeNull();
    saved.mockReset();
    expect(save()).toBeUndefined();
  });

  it('says why an agent was not found', async () => {
    open('a2a');
    change('Address', 'https://agents.example.com');
    vi.spyOn(backend, 'lookUpAgent').mockRejectedValue(
      new Error('Orchevia found no agent at agents.example.com.'),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Look it up' }));
    expect(
      await screen.findByText('Orchevia found no agent at agents.example.com.'),
    ).toBeInTheDocument();
  });

  it('chooses an agent of Mistral by its name', async () => {
    await backend.saveKey('mine', 'secret-value', ['api.mistral.ai']);
    open('mistral-agent');
    await screen.findByRole('option', { name: 'mine' });
    change('Key', 'mine');
    await screen.findByRole('option', { name: 'Travel planner' });
    change('Agent', 'ag_example_1');
    fireEvent.click(screen.getByRole('radio', { name: 'It only answers' }));
    expect(save()).toMatchObject({
      name: 'Travel planner',
      model: 'ag_example_1',
      connection: { service: 'mistral-agent', key: 'mine', answersOnly: true },
    });
  });

  it('takes the kind of work away when an AI becomes such an agent', () => {
    open();
    change('AI service', 'dify');
    change('Address', 'https://api.dify.ai/v1');
    expect(screen.queryByLabelText('Model')).toBeNull();
    expect(save()).toMatchObject({
      name: 'Dify',
      role: undefined,
      connection: { service: 'dify', address: 'https://api.dify.ai/v1' },
    });
    const work = screen.getByLabelText('Kind of work');
    expect(work).toHaveTextContent('Researcher');
    expect(work).not.toHaveTextContent('Workflow generator');
  });
});

describe('connecting an AI service', () => {
  it('keeps who is asked when it does not answer', async () => {
    const other = { ...createDefaultProfile('claude'), id: 'claude', name: 'Claude' };
    useAppStore.setState({ profiles: [other] });
    await backend.saveKey('mine', 'secret-value', ['api.anthropic.com']);
    open();
    const more = screen.getByText('Name, kind of work and more').closest('details');
    expect(more).not.toHaveAttribute('open');
    expect(more).toContainElement(screen.getByLabelText('If it does not answer, ask'));
    change('If it does not answer, ask', 'claude');
    await screen.findByRole('option', { name: 'mine' });
    change('Key', 'mine');
    fireEvent.click(await screen.findByRole('button', { name: 'claude-sonnet-5-6' }));
    expect(save()).toMatchObject({ secondChoice: 'claude' });
  });

  it('needs a key and a model, and nothing else', async () => {
    await backend.saveKey('claude', 'secret-value', ['api.anthropic.com']);
    open();
    expect(save()).toBeUndefined();
    expect(screen.getByRole('alert')).toHaveTextContent('Anthropic needs a key.');
    await screen.findByRole('option', { name: 'claude' });
    change('Key', 'claude');
    fireEvent.click(await screen.findByRole('button', { name: 'claude-sonnet-5-6' }));
    expect(save()).toMatchObject({
      name: 'Anthropic — General purpose',
      adapter: 'direct',
      model: 'claude-sonnet-5-6',
      role: 'generalPurpose',
      connection: { service: 'anthropic', key: 'claude', files: 'write', web: false },
    });
  });

  it('warns when the key may not go to the service', async () => {
    await backend.saveKey('shop', 'secret-value', ['shop.example']);
    open();
    await screen.findByRole('option', { name: 'shop' });
    change('Key', 'shop');
    fireEvent.click(
      await screen.findByRole('button', { name: 'Allow api.anthropic.com' }),
    );
    await waitFor(async () =>
      expect((await backend.listKeys())[0]?.hosts).toContain('api.anthropic.com'),
    );
  });

  it('keeps what the model may do when the service changes, never the key', async () => {
    await backend.saveKey('claude', 'secret-value', ['api.anthropic.com']);
    useAppStore.setState({
      mcpServers: [
        {
          id: 'mail',
          name: 'Mail',
          command: 'mail',
          args: [],
          enabled: true,
        },
      ],
    });
    open();
    await screen.findByRole('option', { name: 'claude' });
    change('Key', 'claude');
    fireEvent.click(screen.getByRole('radio', { name: 'Read' }));
    fireEvent.click(screen.getByLabelText('Read web pages'));
    fireEvent.click(screen.getByLabelText('Use Mail'));
    expect(screen.getByText(/can do everything that a chosen app can do/)).toBeVisible();
    change('AI service', 'ollama');
    expect(screen.queryByLabelText('Key')).toBeNull();
    change('Model', 'tiny');
    const profile = save();
    expect(profile?.name).toBe('Ollama — General purpose');
    expect(profile?.connection).toEqual({
      service: 'ollama',
      files: 'read',
      web: true,
      apps: ['mail'],
    });
    // Perplexity only looks things up and answers.
    change('AI service', 'perplexity');
    expect(screen.queryByText('What it may do')).toBeNull();
    change('Model', 'sonar');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Perplexity needs a key.');
  });

  it('keeps a name that a person wrote', () => {
    open('ollama');
    change('Name', 'My helper');
    change('Kind of work', 'writer');
    change('Model', 'tiny');
    change('Stop a step after (minutes)', '5');
    expect(save()).toMatchObject({
      name: 'My helper',
      role: 'writer',
      defaultTimeoutSecs: 300,
    });
  });

  it('says why the models cannot be read, and tries again', async () => {
    const list = vi
      .spyOn(backend, 'listAiModels')
      .mockRejectedValueOnce(new Error('Ollama does not answer.'));
    open('ollama');
    expect(await screen.findByText(/Ollama does not answer/)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('button', { name: 'example-large' })).toBeVisible();
    expect(list).toHaveBeenCalledTimes(2);
  });
});
