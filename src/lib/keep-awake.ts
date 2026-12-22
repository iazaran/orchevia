/** When Orchevia keeps the computer from going to sleep by itself. */
export type KeepAwake = 'never' | 'runs' | 'always';

export const KEEP_AWAKE_SETTING = 'power.keepAwake';

export const KEEP_AWAKE_CHOICES: readonly { value: KeepAwake; label: string }[] = [
  { value: 'runs', label: 'While a workflow runs' },
  { value: 'always', label: 'As long as Orchevia is open' },
  { value: 'never', label: 'Never' },
];

/** The saved choice. Anything else counts as the default, like the desktop. */
export function parseKeepAwake(value: string | null): KeepAwake {
  return value === 'never' || value === 'always' ? value : 'runs';
}
