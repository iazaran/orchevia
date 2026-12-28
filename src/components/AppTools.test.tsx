// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { serviceProfile, type AgentProfile } from '../lib/agents';
import { aiService } from '../lib/ai-services';
import { __setMockBackendForTests, type Backend } from '../lib/backend';
import type { KnownTool, McpServerConfig } from '../lib/integrations';
import { OLDER_COMPUTER } from '../lib/lookout';
import { useAppStore } from '../store';
import { AiServiceEditor } from './AiServiceFields';

let backend: Backend;
const saved = vi.fn<(profile: AgentProfile) => void>();
const user = userEvent.setup();
const app = (id: string, name: string): McpServerConfig => ({
  id,
  name,
  command: id,
  args: [],
  enabled: true,
});

beforeEach(async () => {
  localStorage.clear();
  backend = __setMockBackendForTests();
  const mcpServers = [app('mail', 'Mail'), app('notes', 'Notes')];
  for (const server of mcpServers) await backend.saveMcpServer(server);
  useAppStore.setState({ profiles: [], mcpServers });
  saved.mockReset();
});
afterEach(cleanup);

const remember = (tools: KnownTool[]): void => {
  vi.spyOn(backend, 'rememberedMcpTools').mockResolvedValue({
    mail: { tools, checkedAt: '2026-12-28T10:00:00Z' },
  });
};
const open = (connection: Partial<AgentProfile['connection']> = {}): void => {
  const service = aiService('ollama');
  if (service === undefined) throw new Error('no service');
  const profile = serviceProfile(service, []);
  render(
    <AiServiceEditor
      initial={{
        ...profile,
        model: 'tiny',
        connection: { service: 'ollama', apps: ['mail'], ...connection },
      }}
      saving={false}
      onCancel={() => undefined}
      onSave={saved}
    />,
  );
};
const save = async (): Promise<AgentProfile['connection']> => {
  await user.click(screen.getByRole('button', { name: 'Save' }));
  return saved.mock.lastCall?.[0].connection;
};
const mail = (): HTMLElement => screen.getByRole('radiogroup', { name: 'Tools of Mail' });
const pick = (choice: string): Promise<void> =>
  user.click(within(mail()).getByRole('radio', { name: choice }));

it('allows all tools until a person chooses, and then only the chosen ones', async () => {
  remember([
    { name: 'find_mail', about: 'Find a mail', saysReadsOnly: true },
    { name: 'send_mail', about: 'Send a mail' },
  ]);
  open();
  await vi.waitFor(() => {
    expect(within(mail()).getByRole('radio', { name: 'Only some tools' })).toBeEnabled();
  });
  expect(within(mail()).getByRole('radio', { name: 'All tools' })).toBeChecked();
  expect(screen.getByText(/can do everything that a chosen app can do/)).toBeVisible();
  expect(screen.getByText(/Claude Code and Codex have\s+their own rules/)).toBeVisible();
  expect(await save()).not.toHaveProperty('appTools');

  await pick('Only some tools');
  saved.mockReset();
  expect(await save()).toBeUndefined();
  expect(screen.getByRole('alert')).toHaveTextContent('Choose at least one tool');
  const find = screen.getByRole('checkbox', { name: 'find_mail' });
  expect(find).toHaveAccessibleDescription(
    'Find a mail · The app says that it only reads.',
  );
  expect(screen.getByRole('checkbox', { name: 'send_mail' })).toHaveAccessibleDescription(
    'Send a mail',
  );
  await user.click(find);
  expect(screen.getByText('1 of 2 tools are chosen.')).toBeVisible();
  expect(screen.getByText(/can use the tools that you allow here/)).toBeVisible();
  expect(await save()).toMatchObject({
    apps: ['mail'],
    appTools: { mail: ['find_mail'] },
  });

  // Another service changes nothing about it, and "All tools" takes it back.
  await user.selectOptions(screen.getByLabelText('AI service'), 'lmstudio');
  expect(screen.getByRole('checkbox', { name: 'find_mail' })).toBeChecked();
  await pick('All tools');
  await user.type(screen.getByLabelText('Model'), 'tiny');
  expect((await save())?.appTools).toBeUndefined();
});

it('keeps a chosen tool in sight that the app does not have any more', async () => {
  remember([{ name: 'find_mail' }]);
  open({ appTools: { mail: ['send_mail', 'find_mail'] } });
  const gone = await screen.findByRole('checkbox', { name: 'send_mail' });
  await vi.waitFor(() => {
    expect(gone).toHaveAccessibleDescription(/did not have this tool/);
  });
  await user.click(gone);
  expect(screen.queryByRole('checkbox', { name: 'send_mail' })).toBeNull();
  expect((await save())?.appTools).toEqual({ mail: ['find_mail'] });
});

it('looks for the tools of an app that it does not know yet, and only then', async () => {
  const list = vi.spyOn(backend, 'mcpListTools');
  open({ appTools: { mail: [] } });
  expect(
    await screen.findByText('Orchevia does not know the tools of this app yet.'),
  ).toBeVisible();
  expect(list).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: 'Look for its tools' }));
  await user.click(await screen.findByRole('checkbox', { name: 'example_tool' }));
  expect(list).toHaveBeenCalledExactlyOnceWith('mail');
  expect((await save())?.appTools).toEqual({ mail: ['example_tool'] });
  list.mockRejectedValue(new Error('The app did not start.'));
  await user.click(screen.getByRole('button', { name: 'Look again' }));
  expect(await screen.findByText('The app did not start.')).toBeVisible();
  expect(screen.getByRole('checkbox', { name: 'example_tool' })).toBeChecked();
});

it('finds a tool in a long list and keeps what is out of sight', async () => {
  remember(
    Array.from({ length: 140 }, (_, at) => ({
      name: `tool_${String(at)}`,
      about: at === 7 ? 'Send a letter' : 'Something else',
    })),
  );
  open({ appTools: { mail: ['tool_3'] } });
  await user.type(
    await screen.findByRole('searchbox', { name: 'Find a tool of Mail' }),
    'LETTER',
  );
  expect(screen.queryByRole('checkbox', { name: 'tool_3' })).toBeNull();
  await user.click(screen.getByRole('checkbox', { name: 'tool_7' }));
  expect((await save())?.appTools).toEqual({ mail: ['tool_3', 'tool_7'] });
});

it('offers every tool of a very long list once the app was asked', async () => {
  const all = Array.from({ length: 502 }, (_, at) => ({
    name: `tool_${String(at)}`,
    description: `Does ${String(at)}\nand more`,
  }));
  // Orchevia keeps the first 500.
  remember(all.slice(0, 500).map(({ name }) => ({ name })));
  vi.spyOn(backend, 'mcpListTools').mockResolvedValue(all);
  open({ appTools: { mail: ['tool_501', 'gone'] } });
  const box = (name: string): HTMLElement => screen.getByRole('checkbox', { name });
  await user.type(
    await screen.findByRole('searchbox', { name: 'Find a tool of Mail' }),
    '50',
  );
  // It may be one of those that were not kept.
  expect(box('tool_501')).toHaveAccessibleDescription('');
  expect(screen.queryByRole('checkbox', { name: 'tool_500' })).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Look again' }));
  await user.click(await screen.findByRole('checkbox', { name: 'tool_500' }));
  expect(box('tool_501')).toHaveAccessibleDescription('Does 501');
  await user.clear(screen.getByRole('searchbox'));
  expect(box('gone')).toHaveAccessibleDescription(/did not have this tool/);
  expect((await save())?.appTools).toEqual({ mail: ['tool_501', 'gone', 'tool_500'] });
});

it('offers no choice that an older computer would drop', async () => {
  vi.spyOn(backend, 'rememberedMcpTools').mockRejectedValue(
    'Update Orchevia on the selected computer to use this action.',
  );
  open();
  expect(await screen.findByText(new RegExp(OLDER_COMPUTER.slice(0, 40)))).toBeVisible();
  expect(within(mail()).getByRole('radio', { name: 'Only some tools' })).toBeDisabled();
});
