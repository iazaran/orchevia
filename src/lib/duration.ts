// Lengths of time with their unit (v1.2.0).

export const UNITS = [
  { value: 'hours', seconds: 3600 },
  { value: 'minutes', seconds: 60 },
  { value: 'seconds', seconds: 1 },
] as const;

export const unitOf = (secs: number): (typeof UNITS)[number] =>
  UNITS.find((unit) => secs > 0 && secs % unit.seconds === 0) ??
  UNITS[Number.isInteger(secs) ? 1 : 2];

/** “3 minutes”. */
export function durationText(secs: number): string {
  const unit = unitOf(secs);
  const count = secs / unit.seconds;
  return `${String(count)} ${count === 1 ? unit.value.slice(0, -1) : unit.value}`;
}
