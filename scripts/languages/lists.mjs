// The lists in `src/languages`: read them, check them, write them.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './collect.mjs';

/** English is the source itself. */
export const LANGUAGES = { fr: 'French', nl: 'Dutch', de: 'German', es: 'Spanish' };
const FOLDER = join(ROOT, 'src', 'languages');
export const listFile = (name) => join(FOLDER, `${name}.json`);
export const readList = (name) => JSON.parse(readFileSync(listFile(name), 'utf8'));

const order = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
/** Sorted, one line for each message, so that two people can work side by side. */
export const written = (list) =>
  `${JSON.stringify(Object.fromEntries(Object.entries(list).sort(([a], [b]) => order(a, b))), null, 2)}\n`;

const all = (text, pattern) => (text.match(pattern) ?? []).sort().join(' ');

/** What a translation lost or broke, in words, or `null` when it is good. */
export function problem(message, text) {
  if (typeof text !== 'string' || text.trim() === '') return 'is empty';
  // French has a narrow one before a colon, which does not break the line.
  if (/^[ \t\r\n]|[ \t\r\n]$/.test(text)) return 'has a space at its start or end';
  const numbers = /(?<!\{)\{\d+\}(?!\})/g;
  if (all(message, numbers) !== all(text, numbers))
    return `needs the numbers ${all(message, numbers) || '(none)'}`;
  const tags = /<\/?\d+\/?>/g;
  if (all(message, tags) !== all(text, tags))
    return `needs the tags ${all(message, tags) || '(none)'}`;
  const open = [];
  for (const [, close, tag, empty] of text.matchAll(/<(\/?)(\d+)(\/?)>/g)) {
    if (empty) continue;
    if (!close) open.push(tag);
    else if (open.pop() !== tag) return 'has its tags in the wrong order';
  }
  const names = /\{\{[^{}]*\}\}/g;
  if (all(message, names) !== all(text, names))
    return `needs the names ${all(message, names) || '(none)'}`;
  const code = /`[^`]+`/g;
  if (all(message, code) !== all(text, code))
    return `needs the code ${all(message, code) || '(none)'} as it is`;
  return null;
}

/** What is missing, not used any more or broken in one list. */
export function compare(messages, list) {
  const missing = Object.keys(messages).filter((one) => list[one] === undefined);
  const unused = Object.keys(list).filter((one) => messages[one] === undefined);
  const broken = Object.entries(list)
    .map(([message, text]) => ({ message, text, problem: problem(message, text) }))
    .filter((one) => one.problem !== null);
  return { missing, unused, broken };
}

/** Texts that many places share come first, then file by file, the pages before the core. */
export function inWorkingOrder(messages) {
  const rank = (file) =>
    file === 'src/App.tsx'
      ? '0'
      : file.startsWith('src/components/')
        ? `1${file}`
        : file.startsWith('src/') && !file.endsWith('.json')
          ? `2${file}`
          : file.endsWith('.json')
            ? `3${file}`
            : `4${file}`;
  const place = ([, about]) =>
    about.in.length >= 4 ? '' : about.in.map(rank).sort(order)[0];
  return Object.entries(messages)
    .map((one) => ({ one, at: place(one) }))
    .sort((a, b) => order(a.at, b.at) || order(a.one[0], b.one[0]))
    .map(({ one }) => one);
}

/** `2/4` is the second of four shares. A message stays in its share. */
export function share(entries, wanted) {
  if (!wanted) return entries;
  const [part, of] = wanted.split('/').map(Number);
  if (!(part >= 1 && part <= of)) throw new Error('Write a share such as 2/4.');
  const size = Math.ceil(entries.length / of);
  return entries.slice((part - 1) * size, part * size);
}

/** A short name of a message, so that nobody has to write the English again. */
export const idOf = (message) =>
  createHash('sha256').update(message).digest('hex').slice(0, 8);

/** The message of each answer, which has its id or its English text. */
export function byMessage(messages, answers) {
  const ids = new Map();
  for (const message of Object.keys(messages)) {
    const id = idOf(message);
    if (ids.has(id)) throw new Error(`Two texts have the id ${id}. Answer with "en".`);
    ids.set(id, message);
  }
  return Object.entries(answers).map(([key, text]) => [
    messages[key] === undefined ? (ids.get(key) ?? key) : key,
    text,
  ]);
}

/**
 * Answers as `{ "id": "translation" }`, with the English text for the id, or as
 * the lines of `next` with `to`.
 */
export function readAnswers(text) {
  const out = {};
  const add = (one) => {
    if (typeof one.en === 'string' || typeof one.to === 'string') {
      if (typeof one.to === 'string' && one.to !== '') out[one.en ?? one.id] = one.to;
    } else Object.assign(out, one);
  };
  let whole;
  try {
    whole = JSON.parse(text);
  } catch {
    text.split('\n').forEach((line, at) => {
      if (line.trim() === '') return;
      try {
        add(JSON.parse(line));
      } catch {
        throw new Error(`Line ${at + 1} is not JSON.`);
      }
    });
    return out;
  }
  (Array.isArray(whole) ? whole : [whole]).forEach(add);
  return out;
}

const wait = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
/** Change a list while nobody else does. */
export function changeList(name, change) {
  const lock = `${listFile(name)}.lock`;
  for (let tries = 0; ; tries++) {
    try {
      mkdirSync(lock);
      break;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      if (tries > 200)
        throw new Error(`Somebody else writes this list. If not, delete ${lock}.`);
      wait(50);
    }
  }
  try {
    const list = readList(name);
    change(list);
    const next = `${listFile(name)}.new`;
    writeFileSync(next, written(list));
    renameSync(next, listFile(name));
  } finally {
    rmdirSync(lock);
  }
}
