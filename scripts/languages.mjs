#!/usr/bin/env node
// The texts of the app in five languages. `docs/languages.md` explains it.
import { readFileSync, writeFileSync } from 'node:fs';
import { collect, listed, listedNames } from './languages/collect.mjs';
import {
  byMessage,
  changeList,
  compare,
  idOf,
  inWorkingOrder,
  LANGUAGES,
  listFile,
  problem,
  readAnswers,
  readList,
  share,
} from './languages/lists.mjs';

const HELP = `The texts of Orchevia in French, Dutch, German and Spanish.

  node scripts/languages.mjs                     what is missing in each language
  node scripts/languages.mjs collect             find all texts again, after a change in the source
  node scripts/languages.mjs next de 200         the next 200 texts without a German translation
  node scripts/languages.mjs next de 200 2/4     the same for the second of four people
  node scripts/languages.mjs apply de FILE       put the answers of FILE into the German list
  node scripts/languages.mjs tidy de             remove translations of texts that are gone
  node scripts/languages.mjs left-out            texts of the source that are not taken, to look for gaps

FILE is JSON with the ids of "next" and the translations: {"0f3a9c1d": "Sichern"}
Add "in PART" to "next" for the texts of some files only: next de 200 in HomeView,App.tsx
`;

const say = (text) => process.stdout.write(`${text}\n`);
const fail = (text) => {
  process.stderr.write(`${text}\n`);
  process.exitCode = 1;
};

const [what = 'check', language, ...rest] = process.argv.slice(2);

function check() {
  const messages = readList('messages');
  const total = Object.keys(messages).length;
  say(`${total} texts`);
  const found = collect();
  if (
    listed(found) !== readFileSync(listFile('messages'), 'utf8') ||
    listedNames(found) !== readFileSync(listFile('names'), 'utf8')
  )
    fail('messages.json is out of date. Run: node scripts/languages.mjs collect');
  for (const [id, name] of Object.entries(LANGUAGES)) {
    const { missing, unused, broken } = compare(messages, readList(id));
    say(
      `${name}: ${total - missing.length} translated, ${missing.length} missing, ${unused.length} not used any more, ${broken.length} broken`,
    );
    for (const one of broken.slice(0, 20))
      fail(
        `  ${JSON.stringify(one.message)} ${one.problem}: ${JSON.stringify(one.text)}`,
      );
  }
}

function next() {
  const at = rest.indexOf('in');
  const [part] = at < 0 ? [] : rest.splice(at, 2).slice(1);
  const count = Number(rest[0] ?? 100);
  if (!Number.isInteger(count) || count < 1)
    throw new Error('Write how many texts, such as 200.');
  const list = readList(language);
  const wanted = share(inWorkingOrder(readList('messages')), rest[1])
    .filter(([message]) => list[message] === undefined)
    .filter(
      ([, about]) =>
        !part ||
        part.split(',').some((one) => about.in.some((file) => file.includes(one))),
    );
  for (const [en, about] of wanted.slice(0, count))
    say(
      JSON.stringify({
        id: idOf(en),
        en,
        to: '',
        as: about.as.join(', '),
        in: about.in.slice(0, 3).join(', '),
        ...(about.with ? { with: about.with } : {}),
      }),
    );
  process.stderr.write(
    `${Math.min(count, wanted.length)} of ${wanted.length} missing texts\n`,
  );
}

function apply() {
  if (!rest[0]) throw new Error('Name the file with the answers.');
  const messages = readList('messages');
  const answers = byMessage(messages, readAnswers(readFileSync(rest[0], 'utf8')));
  let taken = 0;
  changeList(language, (list) => {
    for (const [message, text] of answers) {
      const wrong = messages[message]
        ? problem(message, text)
        : 'is not a text of the app';
      if (wrong) fail(`Left out: ${JSON.stringify(message)} ${wrong}`);
      else {
        list[message] = text;
        taken++;
      }
    }
  });
  say(`${taken} of ${answers.length} answers are in the ${LANGUAGES[language]} list.`);
}

function tidy() {
  const messages = readList('messages');
  let gone = 0;
  changeList(language, (list) => {
    for (const message of Object.keys(list))
      if (messages[message] === undefined) {
        delete list[message];
        gone++;
      }
  });
  say(`${gone} translations removed.`);
}

function leftOut() {
  collect({
    left: (text, { how, name, inside }, file) => {
      if (/\p{L}{2}/u.test(text))
        say(`${file}\t${inside}\t${how} ${name}\t${JSON.stringify(text)}`);
    },
  });
}

try {
  if (['next', 'apply', 'tidy'].includes(what) && !LANGUAGES[language])
    throw new Error(`Choose a language: ${Object.keys(LANGUAGES).join(', ')}.`);
  if (what === 'check') check();
  else if (what === 'collect') {
    const all = collect();
    writeFileSync(listFile('messages'), listed(all));
    writeFileSync(listFile('names'), listedNames(all));
    say(`${all.size} texts in messages.json.`);
  } else if (what === 'next') next();
  else if (what === 'apply') apply();
  else if (what === 'tidy') tidy();
  else if (what === 'left-out') leftOut();
  else {
    say(HELP);
    if (!/^(?:help|--help|-h)$/.test(what)) process.exitCode = 1;
  }
} catch (error) {
  fail(error.message);
}
