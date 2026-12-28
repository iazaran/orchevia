// Every text of the app that people can see, from the interface, the core, the
// app shell and the lists of apps and templates.
import { readdirSync, readFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compile } from './compile.mjs';
import { collectRust } from './collect-rust.mjs';
import { collectTs, shownBy } from './collect-ts.mjs';
import { ALSO, leftOut, namesIn } from './left-out.mjs';
import { givesName, inAStep, technical } from './words.mjs';

export const ROOT = fileURLToPath(new URL('../..', import.meta.url));

/** Files that hold texts next to data: which properties are for people. */
const DATA = {
  'src/lib/agent-effort.json': /./,
  'src/lib/assistants.json': /^(?:name|label|about|hint|never|says|subject|description)$/,
  'src/lib/business-apps.json':
    /^(?:label|name|about|keyLabel|steps|note|help|needs|none|careful|where|allows|list|says)$/,
  'src/lib/cli-presets.json': /^(?:notes|setup)$/,
  'src/lib/work-profiles.json': /^(?:label|blurb|ideas)$/,
};
const TEMPLATES = 'src/lib/builtin-templates.json';

function files(folder) {
  return readdirSync(join(ROOT, folder), { recursive: true })
    .map((one) => `${folder}/${one.split(sep).join('/')}`)
    .sort();
}
const isSource = (file) =>
  /\.tsx?$/.test(file) &&
  !/\.test\.|^src\/test\/|\.d\.ts$|\/mock-|^src\/languages\//.test(file);
const isCore = (file) =>
  file.endsWith('.rs') && !/(?:_tests|\/tests|\/cases)\.rs$|\/tests\//.test(file);

/**
 * The numbers of a message that hold a name, so that nothing looks it up. In
 * quotes that is clear without the list.
 */
const namesOf = (text, parts) =>
  parts.flatMap((part, at) => {
    const [, before = '', after = ''] = text.split(
      new RegExp(`(.?)\\{${at}\\}(.?)`, 'u'),
    );
    const quoted = /[“‘"'`]/.test(before) && /[”’"'`]/.test(after);
    return !quoted && givesName(part) ? [at] : [];
  });

/**
 * All messages: `Map(text → { in: files, as: places, with: parts })`. `left`
 * gets the texts that were not taken, for a look by a person.
 */
export function collect({ left = () => {} } = {}) {
  const all = new Map();
  const take = (file) => (text, about) => {
    const clean = text.trim();
    if (clean === '' || patterns(file).some((one) => one.test(clean))) return;
    let one = all.get(clean);
    if (!one) all.set(clean, (one = { in: new Set(), as: new Set(), with: [] }));
    one.in.add(file);
    if (about.where) one.as.add(about.where);
    const parts = [...about.parts, ...about.tags.map((tag, at) => `<${at + 1}> ${tag}`)];
    // A number has a name in it only when it does so everywhere.
    const names = namesOf(clean, about.parts);
    one.names = one.names ? one.names.filter((at) => names.includes(at)) : names;
    if (one.with.length === 0)
      one.with = parts.map((part) => (part.length > 60 ? `${part.slice(0, 59)}…` : part));
  };
  const patterns = (file) => {
    const skip = leftOut(file);
    return skip === true ? [] : skip.filter((one) => one instanceof RegExp);
  };
  const named = (skip) => skip.filter((one) => typeof one === 'string');
  const read = (file) => readFileSync(join(ROOT, file), 'utf8');

  const source = files('src').filter(isSource);
  const everywhere = new Set();
  const own = new Map();
  for (const file of source) {
    if (!file.endsWith('.tsx')) continue;
    const names = new Set();
    compile(read(file), file, {
      runtime: '',
      asked: (node) => names.add(shownBy(node)),
    });
    names.delete('');
    own.set(file, names);
    names.forEach((name) => everywhere.add(name));
  }
  for (const file of source) {
    const skip = leftOut(file);
    if (skip === true) continue;
    collectTs(read(file), file, {
      found: take(file),
      left: (text, about) => left(text, about, file),
      skip: named(skip),
      names: namesIn(file),
      shows: own.get(file) ?? new Set(),
      everywhere,
    });
  }
  for (const file of [...files('crates/core/src'), ...files('src-tauri/src')].filter(
    isCore,
  )) {
    const skip = leftOut(file);
    if (skip === true) continue;
    collectRust(read(file), file, {
      found: take(file),
      left: (text, about) => left(text, about, file),
      skip: named(skip),
    });
  }
  for (const [file, texts] of Object.entries(ALSO))
    for (const text of texts) take(file)(text, { where: 'text', parts: [], tags: [] });

  for (const [file, wanted] of Object.entries(DATA)) {
    const look = (value, name, inside = '') => {
      if (typeof value === 'string') {
        // The name of an action or a job is a text, the name of a field is not.
        const fits =
          name === 'name'
            ? /^(?:actions|assistants|jobs|sources|task)$/.test(inside)
            : name !== 'says' || /\.$/.test(value);
        if (fits && wanted.test(name) && !technical(value) && !/^\p{Ll}+$/u.test(value))
          take(file)(value, { where: name, parts: [], tags: [] });
      } else if (Array.isArray(value)) value.forEach((one) => look(one, name, inside));
      else if (value && typeof value === 'object')
        for (const [key, one] of Object.entries(value)) look(one, key, name);
    };
    look(JSON.parse(read(file)), '');
  }
  for (const template of JSON.parse(read(TEMPLATES))) {
    const say = (text, where) => {
      if (typeof text === 'string' && /\p{L}{2}/u.test(text))
        take(TEMPLATES)(text, {
          where: `${where} (${template.name})`,
          parts: [],
          tags: [],
        });
    };
    say(template.name, 'name');
    say(template.description, 'description');
    say(template.workflow.name, 'name');
    // Its own steps, and those for each app that it can take its list from.
    const nodes = [template.workflow, ...(template.sources ?? [])].flatMap(
      (one) => one.nodes,
    );
    for (const { label, config } of nodes) {
      say(label, 'step');
      say(config.message, 'message');
      if (!/^\{\{[^{}]*\}\}$/.test(config.subject ?? '')) say(config.subject, 'title');
      // What `your-words.ts` writes into a new workflow in the language of the person.
      const write = (text, where) => inAStep(text ?? '') && say(text.trim(), where);
      write(config.file?.text, 'file');
      for (const { says } of config.checks ?? []) write(says, 'check');
      for (const change of config.data?.changes ?? []) {
        write(change.template, 'text');
        write(change.empty, 'text');
        for (const { lead } of change.op === 'pick' ? change.values : [])
          write(lead?.replace(/^[\s,.;]+/, ''), 'before a value');
        for (const { name } of change.op === 'check' ? change.sources : [])
          write(name, 'source');
      }
    }
    for (const input of template.workflow.inputs ?? []) {
      say(input.label, 'question');
      say(input.description, 'help');
      (input.options ?? []).forEach((one) => say(one, 'choice'));
      if (!input.options && /\s|^\p{Lu}/u.test(input.default ?? ''))
        say(input.default, 'usual answer');
    }
  }
  return all;
}

const order = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** The list as it is kept in `messages.json`: one line for each message. */
export function listed(all) {
  const lines = [...all]
    .sort(([a], [b]) => order(a, b))
    .map(([text, one]) => {
      const about = {
        in: [...one.in].sort(order),
        as: [...one.as].sort(order).slice(0, 3),
      };
      if (one.with.length > 0) about.with = one.with;
      if (one.names?.length > 0) about.names = one.names;
      return `${JSON.stringify(text)}: ${JSON.stringify(about)}`;
    });
  return `{\n${lines.join(',\n')}\n}\n`;
}

/** The messages with names in them, as the app loads them: `names.json`. */
export const listedNames = (all) =>
  `${JSON.stringify(
    Object.fromEntries(
      [...all]
        .filter(([, one]) => one.names?.length > 0)
        .sort(([a], [b]) => order(a, b))
        .map(([text, one]) => [text, one.names]),
    ),
    null,
    1,
  )}\n`;
