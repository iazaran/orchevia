import { act, render, renderHook, screen } from '@testing-library/react';
import { afterEach, expect, it, vi, type MockInstance } from 'vitest';
import * as backend from '../lib/backend';
import { examplePath } from '../lib/system';
import { DirPicker } from './DirPicker';
import { useSystem } from './useSystem';

afterEach(() => {
  vi.restoreAllMocks();
});

/** A paired browser on Windows, and the computer that it controls. */
function pairWith(
  answer: () => Promise<string>,
): MockInstance<backend.Backend['desktopInfo']> {
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Win32');
  vi.spyOn(backend, 'pairedBrowser').mockReturnValue({} as backend.PairedBrowser);
  const mock = backend.__setMockBackendForTests();
  const info = mock.desktopInfo();
  return vi
    .spyOn(mock, 'desktopInfo')
    .mockImplementation(async () => ({ ...(await info), platform: await answer() }));
}

it('takes the system of its own window in the desktop app', () => {
  for (const [platform, system] of [
    ['Win32', 'windows'],
    ['MacIntel', 'macos'],
    ['Linux x86_64', 'linux'],
  ]) {
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue(platform ?? '');
    expect(renderHook(() => useSystem()).result.current).toBe(system);
  }
  expect(examplePath('project', 'windows')).toBe('C:\\path\\to\\project');
  expect(examplePath('project', 'macos')).toBe('/path/to/project');
});

it('asks the computer when the window is a paired browser', async () => {
  for (const [platform, system] of [
    ['linux', 'linux'],
    ['windows', 'windows'],
    ['other', null],
  ] as const) {
    pairWith(() => Promise.resolve(platform));
    const { result } = renderHook(() => useSystem());
    expect(result.current).toBeNull();
    await act(async () => new Promise((done) => setTimeout(done, 0)));
    expect(result.current, platform).toBe(system);
  }
});

it('asks once for all fields, and again after a failure', async () => {
  let answer = (): Promise<string> => Promise.reject(new Error('offline'));
  const asked = pairWith(() => answer());
  const fields = (
    <>
      <DirPicker id="a" label="First" value="" onChange={() => undefined} />
      <DirPicker
        id="b"
        label="Second"
        value=""
        example="folder"
        onChange={() => undefined}
      />
    </>
  );
  const first = render(fields);
  await act(async () => new Promise((done) => setTimeout(done, 0)));
  expect(asked).toHaveBeenCalledTimes(1);
  expect(screen.getByLabelText('First')).toHaveAttribute('placeholder', 'Full path');
  first.unmount();
  answer = () => Promise.resolve('linux');
  render(fields);
  expect(await screen.findByPlaceholderText('/path/to/repo')).toBeVisible();
  expect(screen.getByLabelText('Second')).toHaveAttribute(
    'placeholder',
    '/path/to/folder',
  );
  expect(asked).toHaveBeenCalledTimes(2);
});
