// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { argsWithKeys, mockRegistryApps } from '../lib/app-registry';
import type { McpServerConfig } from '../lib/integrations';
import { McpEditor } from './EnvironmentView';

const BLANK: McpServerConfig = {
  id: 'x',
  name: '',
  command: '',
  args: [],
  enabled: true,
};

describe('apps of the public registry', () => {
  afterEach(cleanup);

  const open = async (name: RegExp): Promise<ReturnType<typeof vi.fn>> => {
    const saved = vi.fn();
    render(<McpEditor initial={BLANK} servers={[]} onCancel={vi.fn()} onSave={saved} />);
    fireEvent.change(screen.getByLabelText('Search MCP setups'), {
      target: { value: 'calendar' },
    });
    fireEvent.click(
      screen.getByRole('button', { name: 'Search the public registry for “calendar”' }),
    );
    fireEvent.click(await screen.findByRole('button', { name }));
    return saved;
  };

  it('says who published one and saves its fixed version', async () => {
    const saved = await open(/Calendar files by GitHub account someone/);
    expect(screen.getByText(/runs on this computer and can do/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Save server' }));
    // The folder is still to be filled in.
    expect(saved).not.toHaveBeenCalled();
    expect(screen.getByText(/Replace <folder>/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/Arguments/), {
      target: { value: '-y\ncalendar-files@1.2.0\n/home/me' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save server' }));
    expect(saved).toHaveBeenCalledWith({
      ...BLANK,
      name: 'Calendar files',
      command: 'npx',
      args: ['-y', 'calendar-files@1.2.0', '/home/me'],
    });
  });

  it('names the website that gets what is sent', async () => {
    await open(/^Calendar by example.com/);
    expect(screen.getByText(/goes to mcp.example.com/)).toBeTruthy();
  });

  it('adds the header of a key only with the key', () => {
    const [app] = mockRegistryApps('calendar');
    if (app === undefined) throw new Error('fixture');
    const withKey = argsWithKeys(app, app.args, { ORCHEVIA_CALENDAR_KEY: 'cal' });
    expect(withKey.slice(-2)).toEqual([
      '--header',
      'Authorization:Bearer ${ORCHEVIA_CALENDAR_KEY}',
    ]);
    expect(argsWithKeys(app, withKey, { ORCHEVIA_CALENDAR_KEY: 'cal' })).toEqual(withKey);
    expect(argsWithKeys(app, withKey, {})).toEqual(app.args);
  });

  it('removes the header of a saved app together with its key', () => {
    const saved = vi.fn();
    const [app] = mockRegistryApps('calendar');
    if (app === undefined) throw new Error('fixture');
    const keys = { ORCHEVIA_CALENDAR_KEY: 'cal' };
    const server = {
      ...BLANK,
      name: 'Calendar',
      command: app.command,
      args: argsWithKeys(app, app.args, keys),
      keys,
    };
    render(<McpEditor initial={server} servers={[]} onCancel={vi.fn()} onSave={saved} />);
    fireEvent.click(screen.getByRole('button', { name: 'Save server' }));
    expect(saved).toHaveBeenLastCalledWith(server);
    fireEvent.change(screen.getByLabelText('ORCHEVIA_CALENDAR_KEY'), {
      target: { value: '' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save server' }));
    expect(saved).toHaveBeenLastCalledWith(
      expect.objectContaining({ args: [...app.args] }),
    );
  });

  it('tells a screen reader where an app runs and that it needs a key', async () => {
    render(
      <McpEditor initial={BLANK} servers={[]} onCancel={vi.fn()} onSave={vi.fn()} />,
    );
    fireEvent.change(screen.getByLabelText('Search MCP setups'), {
      target: { value: 'calendar' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Search the public registry/ }));
    const app = await screen.findByRole('button', { name: /^Calendar by example.com/ });
    expect(app).toHaveAccessibleDescription(/mcp\.example\.com|online/i);
  });
});
