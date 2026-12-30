import { beforeEach, describe, expect, it } from 'vitest';
import cases from '../test/ai-connections.json';
import {
  AI_SERVICES,
  aiService,
  connectionAddress,
  connectionHost,
  connectionProblems,
  connectionShown,
  newConnection,
  staysHere,
  type AiConnection,
} from './ai-services';
import {
  effortChoices,
  profileInstalled,
  profileProviderName,
  serviceProfile,
  switchProfileAdapter,
  validateProfile,
  withRoleFallbacks,
  type AgentProfile,
} from './agents';
import { __setMockBackendForTests, type Backend } from './backend';
import { createEmptyWorkflow, type Workflow } from './workflow';

const ollama = (): AgentProfile => {
  const service = aiService('ollama');
  if (service === undefined) throw new Error('no service');
  return { ...serviceProfile(service, []), model: 'tiny' };
};

describe('AI services', () => {
  it('finds the same problems as the core', () => {
    for (const one of cases as {
      connection: AiConnection;
      model?: string;
      effort?: string;
      problems: string[];
      address?: string;
    }[]) {
      expect(connectionProblems(one.connection, one.model, one.effort)).toEqual(
        one.problems,
      );
      if (one.address !== undefined)
        expect(connectionAddress(one.connection)).toEqual({ address: one.address });
    }
  });

  it('starts with an agent that does every kind of work', () => {
    const profile = ollama();
    expect(validateProfile(profile)).toEqual([]);
    expect(profile.name).toBe('Ollama — General purpose');
    expect(profileProviderName(profile)).toBe('Ollama');
    // There is no program that could be missing.
    expect(profileInstalled(profile, [])).toBeNull();
    const roles = withRoleFallbacks({ generalPurpose: profile.id });
    expect(roles['planning']).toBe(profile.id);
    expect(roles['writer']).toBe(profile.id);
    expect(roles['workflowGenerator']).toBe(profile.id);
  });

  it('gives a second agent of a service another name and no kind of work', () => {
    const service = aiService('ollama');
    if (service === undefined) throw new Error('no service');
    const second = serviceProfile(service, [ollama()]);
    expect(second.role).toBeUndefined();
    expect(second.name).toBe('Ollama');
  });

  it('offers the levels of its service', () => {
    const profile: AgentProfile = {
      ...ollama(),
      connection: { service: 'anthropic', key: 'claude' },
    };
    expect(effortChoices(profile).map((level) => level.value)).toEqual(
      aiService('anthropic')?.efforts,
    );
    expect(effortChoices(profile).every((level) => level.description !== '')).toBe(true);
  });

  it('leaves the service behind when a profile moves to a program', () => {
    const moved = switchProfileAdapter(ollama(), 'claude', {
      isNew: true,
      knownModels: [],
      existing: [],
    });
    expect(moved.connection).toBeUndefined();
    expect(moved.model).toBeUndefined();
  });

  it('lets a key go to its service only', () => {
    expect(connectionHost({ service: 'openai', address: 'https://evil.example' })).toBe(
      'api.openai.com',
    );
    for (const service of AI_SERVICES.filter((s) => s.address !== ''))
      expect(connectionHost(newConnection(service))).not.toBeNull();
  });

  it('says in a sentence what will happen', () => {
    expect(connectionShown({ service: 'ollama', files: 'read', web: true }, 'tiny')).toBe(
      'Ask tiny at Ollama. It can read files, read web pages.',
    );
  });
});

describe('AI services in the preview', () => {
  let backend: Backend;
  let workflow: Workflow;
  beforeEach(() => {
    localStorage.clear();
    backend = __setMockBackendForTests();
    workflow = createEmptyWorkflow('Ask');
    const agent = {
      id: 'ask',
      type: 'agent' as const,
      position: { x: 0, y: 0 },
      config: { agentProfileId: '', prompt: 'Hello' },
    };
    workflow.nodes = [
      { id: 'start', type: 'start', position: { x: 0, y: 0 }, config: {} },
      agent,
      { id: 'end', type: 'end', position: { x: 0, y: 0 }, config: {} },
    ];
    workflow.edges = [
      { id: 'a', source: 'start', target: 'ask' },
      { id: 'b', source: 'ask', target: 'end' },
    ];
  });

  it('does not hand a key to a service that it is not for', async () => {
    await backend.saveKey('other', 'secret-value', ['api.example.com']);
    await expect(
      backend.listAiModels({ service: 'anthropic', key: 'other' }),
    ).rejects.toThrow("The key 'other' may not go to api.anthropic.com.");
  });

  it('does not start a run without the key', async () => {
    const profile: AgentProfile = {
      ...ollama(),
      connection: { service: 'anthropic', key: 'claude' },
    };
    await backend.saveAgentProfile(profile);
    const node = workflow.nodes[1];
    if (node !== undefined) node.config.agentProfileId = profile.id;
    await backend.saveWorkflow(workflow);
    await expect(backend.runWorkflow(workflow.id, {})).rejects.toThrow(
      "The key 'claude' is not saved",
    );
    await expect(
      backend.listAiModels({ service: 'anthropic', key: 'claude' }),
    ).rejects.toThrow('is not saved');
    await backend.saveKey('claude', 'secret-value', ['api.anthropic.com']);
    const models = await backend.listAiModels({ service: 'anthropic', key: 'claude' });
    expect(models[0]?.id).toBe('claude-opus-5-6');
    await expect(backend.runWorkflow(workflow.id, {})).resolves.toBeDefined();
    const shown = await backend.previewAgentCommand(profile.id, 'Hello');
    expect(shown.preview).toBe('Ask tiny at Anthropic. It can only write its answer.');
  });
});

describe('where the questions go', () => {
  it('says so only when they stay on this computer', () => {
    const local: AiConnection = { service: 'ollama' };
    expect(staysHere(local)).toBe(true);
    expect(staysHere({ ...local, address: 'http://192.168.1.7:11434/v1' })).toBe(false);
    expect(staysHere({ ...local, address: 'not an address' })).toBe(false);
    expect(staysHere({ service: 'anthropic' })).toBe(false);
  });
});

it.each([
  ['vercel', 'https://ai-gateway.vercel.sh/v1'],
  ['deepinfra', 'https://api.deepinfra.com/v1/openai'],
  ['scaleway', 'https://api.scaleway.ai/v1'],
  ['sambanova', 'https://api.sambanova.ai/v1'],
  ['siliconflow', 'https://api.siliconflow.com/v1'],
])('keeps the %s service on its own host and asks for a key', (service, address) => {
  const connection = { service, address: 'https://other.example/v1' };
  expect(connectionAddress(connection)).toEqual({ address });
  expect(connectionProblems(connection, 'vendor/model', undefined)).not.toEqual([]);
  expect(
    connectionProblems({ ...connection, key: 'my-key' }, 'vendor/model', undefined),
  ).toEqual([]);
});
