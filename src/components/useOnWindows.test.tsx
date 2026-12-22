import { act, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import * as backend from '../lib/backend';
import { examplePath } from '../lib/system';
import { useOnWindows } from './useOnWindows';

afterEach(() => {
  vi.restoreAllMocks();
});

it('asks the computer when the window is a paired browser', async () => {
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Win32');
  expect(renderHook(() => useOnWindows()).result.current).toBe(true);
  expect(examplePath('project')).toBe('C:\\path\\to\\project');

  vi.spyOn(backend, 'pairedBrowser').mockReturnValue({} as backend.PairedBrowser);
  const mock = backend.getBackend();
  const info = await mock.desktopInfo();
  for (const platform of ['linux', 'windows']) {
    vi.spyOn(mock, 'desktopInfo').mockResolvedValue({ ...info, platform });
    const { result } = renderHook(() => useOnWindows());
    expect(result.current).toBe(false);
    await act(async () => Promise.resolve());
    expect(result.current, platform).toBe(platform === 'windows');
  }
});
