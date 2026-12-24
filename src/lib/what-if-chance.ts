/** Numbers by chance that are the same every time (`what_if/chance.rs`). Both
 * sides use 32 bits only, so that they get the same numbers. */

export const FOR = {
  fails: 1,
  failsAgain: 2,
  yes: 3,
  yesAgain: 4,
  took: 5,
  tookFailed: 6,
  cost: 7,
  asked: 8,
  wait: 9,
  rejected: 10,
  items: 11,
  limit: 12,
  limitWait: 13,
  perWeek: 14,
  minutes: 15,
  day: 16,
  copies: 17,
  moment: 18,
  helps: 19,
} as const;

const mix = (hash: number, value: number): number => {
  let h = hash ^ Math.imul(value, 0xcc9e2d51);
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) + 0x9e3779b9) >>> 0;
};

/** A short mark of a name (FNV-1a). */
export const mark = (name: string): number =>
  new TextEncoder()
    .encode(name)
    .reduce((hash, byte) => Math.imul(hash ^ byte, 0x01000193) >>> 0, 0x811c9dc5);

export const key = (...parts: number[]): number => parts.reduce(mix, 0x5bd1e995);

/** Between 0 and 1, and never one of them. */
export const unit = (from: number): number => (mix(from, 0x2f) + 0.5) / 4294967296;

/** Numbers one after another from one key. */
function stream(from: number): () => number {
  let count = 0;
  return () => unit(mix(from, ++count));
}

function normalOf(next: () => number): number {
  const radius = Math.sqrt(-2 * Math.log(next()));
  return radius * Math.cos(2 * Math.PI * next());
}

/** Marsaglia and Tsang, 2000. */
function gamma(next: () => number, shape: number): number {
  if (shape < 1) {
    const small = Math.pow(next(), 1 / shape);
    return gamma(next, shape + 1) * small;
  }
  const d = shape - 1 / 3;
  const c = 1 / Math.sqrt(9 * d);
  for (;;) {
    const x = normalOf(next);
    const v = Math.pow(1 + c * x, 3);
    if (v > 0 && Math.log(next()) < 0.5 * x * x + d - d * v + d * Math.log(v))
      return d * v;
  }
}

/** How often something happened, out of how many times it could. */
export interface Tally {
  yes: number;
  of: number;
}

/** Typed from, typed to. */
export type Typed = readonly [number, number];

/** A share: seen, typed by the person, or not known. */
export type Share = Tally | Typed | null;

const isTyped = (one: object): one is Typed => Array.isArray(one);

/** What a share is in one possible world; `rare` as in Rust. */
export function drawShare(share: Share, from: number, rare: number): number | null {
  if (share === null) return null;
  if (isTyped(share)) return between(from, share);
  if (share.of === 0) return null;
  const next = stream(from);
  const yes = gamma(next, share.yes + rare);
  const no = gamma(next, share.of - Math.min(share.yes, share.of) + 0.5);
  return yes + no > 0 ? yes / (yes + no) : 0;
}

/** Evenly between two values. The same value twice stays exactly that. */
export const between = (from: number, [low, high]: Typed): number =>
  high <= low ? low : low + unit(from) * (high - low);

/** A time or a cost: seen, typed by the person, or not known. */
export type Amount = { samples: readonly number[]; unsure: number } | Typed | null;

const SPREAD_BEFORE = 0.6;
const WEIGHT_BEFORE = 2;

export function seenAmount(all: readonly number[]): Amount {
  const samples = all.filter((one) => Number.isFinite(one) && one >= 0);
  samples.sort((a, b) => a - b);
  if (samples.length === 0) return null;
  const logs = samples.filter((one) => one > 0).map(Math.log);
  if (logs.length === 0) return { samples, unsure: 0 };
  const mean = logs.reduce((sum, log) => sum + log, 0) / logs.length;
  const apart = logs.reduce((sum, log) => sum + (log - mean) ** 2, 0);
  const spread = Math.sqrt(
    (apart + SPREAD_BEFORE ** 2 * WEIGHT_BEFORE) / (logs.length - 1 + WEIGHT_BEFORE),
  );
  return { samples, unsure: spread / Math.sqrt(logs.length) };
}

/** What a time or a cost is in one world, by the luck of a piece of work. */
export function drawAmount(amount: Amount, from: number): (luck: number) => number {
  if (amount === null) return () => 0;
  if (isTyped(amount)) {
    const value = between(from, amount);
    return () => value;
  }
  const { samples, unsure } = amount;
  const factor = Math.exp(normalOf(stream(from)) * unsure);
  return (luck) =>
    (samples[Math.min(Math.floor(luck * samples.length), samples.length - 1)] ?? 0) *
    factor;
}

/** The value that this share of a sorted list is below. */
export function partOf(sorted: readonly number[], share: number): number | null {
  if (sorted.length === 0) return null;
  const place = share * (sorted.length - 1);
  const low = sorted[Math.floor(place)] ?? 0;
  const high = sorted[Math.ceil(place)] ?? low;
  return low + (high - low) * (place - Math.floor(place));
}
