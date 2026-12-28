import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { collect, listed, listedNames, ROOT } from './languages/collect.mjs';
import { collectRust } from './languages/collect-rust.mjs';
import { collectTs } from './languages/collect-ts.mjs';
import { compile } from './languages/compile.mjs';
import { ALSO, entries } from './languages/left-out.mjs';
import { AFTER, BEFORE } from './languages/shape.mjs';
import { givesName, technical } from './languages/words.mjs';
import {
  compare,
  inWorkingOrder,
  LANGUAGES,
  problem,
  byMessage,
  idOf,
  readAnswers,
  readList,
  share,
  written,
} from './languages/lists.mjs';

const page = (jsx, before = '') => `${before}export const A = (p) => <>${jsx}</>;\n`;
function messagesOf(code) {
  const out = [];
  compile(code, 'A.tsx', { runtime: './r', found: (text) => out.push(text) });
  return out;
}
const texts = (run, code, file, options = {}) => {
  const out = [];
  run(code, file, { ...options, found: (text) => out.push(text) });
  return out;
};

test('a sentence with parts and a bold word is one message', () => {
  assert.deepEqual(
    messagesOf(page('<p>Save {p.n} files in <strong>{p.name}</strong>.</p>')),
    ['Save {0} files in <1>{1}</1>.'],
  );
});

test('a choice of words makes whole messages', () => {
  assert.deepEqual(messagesOf(page("<p>{p.n} step{p.n === 1 ? '' : 's'} left</p>")), [
    '{0} step left',
    '{0} steps left',
  ]);
  assert.deepEqual(
    messagesOf(page("<p title={`Open ${p.on ? 'the list' : 'a file'}`}>x</p>")).slice(
      0,
      2,
    ),
    ['Open the list', 'Open a file'],
  );
});

test('attributes of own components are left to the component', () => {
  assert.deepEqual(messagesOf(page('<Own label="Save now" /><img alt="A hand" />')), [
    'A hand',
  ]);
});

test('nothing changes where a text belongs to a person', () => {
  const code = page(
    '<p dir="auto">{p.text}</p><i translate="no">Home</i><code>pnpm run</code>',
  );
  assert.equal(compile(code, 'A.tsx', { runtime: './r' }), null);
});

test('a compiled file has as many lines as its source', () => {
  const code = page(
    '<p>\n  One {p.a}\n  two <b>\n    three\n  </b>\n</p>\n<p>\n  Four\n</p>',
  );
  const out = compile(code, 'A.tsx', { runtime: './r' });
  assert.equal(out.split('\n').length, code.split('\n').length);
});

test('texts that travel as values are found, code is not', () => {
  const code = `
    const LABELS = { open: 'Open', done: 'Done today' };
    const step = { id: 'open-file', label: 'Read a file', command: 'git status' };
    export const say = (n) => (n === 1 ? \`\${n} run failed.\` : \`\${n} runs failed.\`);
    throw new Error(\`The file \${name} is gone.\`);
    query('SELECT a FROM b WHERE c');
  `;
  assert.deepEqual(texts(collectTs, code, 'a.ts'), [
    'Open',
    'Done today',
    'Read a file',
    '{0} run failed.',
    '{0} runs failed.',
    'The file {0} is gone.',
  ]);
});

test('texts of a list, inside a text and before a command are found', () => {
  assert.deepEqual(
    texts(
      collectTs,
      page("<b>{([['a-b', 'Nothing is sent']] as const).map(([, one]) => one)}</b>"),
      'A.tsx',
    ),
    ['Nothing is sent'],
  );
  const code = `
    const held = (why) => \`Held back. \${why ?? 'It waits for its turn.'}\`;
    const setup = { before: 'Run this in a terminal.', after: 'first line' };
    const look = { className: \`btn \${on ? 'btn-one is-open' : ''}\` };
  `;
  assert.deepEqual(texts(collectTs, code, 'a.ts'), [
    'Held back. {0}',
    'It waits for its turn.',
    'Run this in a terminal.',
  ]);
});

test('texts of the core are found with whole words', () => {
  const code = `
    fn stop(count: usize, name: &str) -> String {
        let s = if count == 1 { "" } else { "s" };
        if name.contains("some words here") { return String::new(); }
        eprintln!("This is only for a log.");
        format!("{count} step{s} of “{name}” \\
                 stopped.")
    }
    #[error("The file {0} is gone.")]
    const ASK: &str = "Tell the AI what to do.";
    #[cfg(test)]
    mod tests { fn a() { say("A text of a test."); } }
  `;
  assert.deepEqual(texts(collectRust, code, 'a.rs', { skip: ['ASK'] }), [
    '{0} step of “{1}” stopped.',
    '{0} steps of “{1}” stopped.',
    'The file {0} is gone.',
  ]);
});

test('a sentence is found also where a word would be a name', () => {
  const code = `
    fn read(name: &str) -> Result<(), Stop> {
        let git = Command::new("git").arg("Not a text here.");
        let kind = kind.unwrap_or("some kind");
        let why = said.unwrap_or_else(|| "It did not answer in time.".into());
        self.blocked.get_or_insert(format!("Orchevia could not read {name}."));
        let account = format!("the connection “{name}”");
        Err(Stop::new(Why::Changed, format!("{name} is not on the page any more.")))
    }
  `;
  assert.deepEqual(texts(collectRust, code, 'a.rs'), [
    'It did not answer in time.',
    'Orchevia could not read {0}.',
    'the connection “{0}”',
    '{0} is not on the page any more.',
  ]);
});

test('a command alone is code, a sentence with one is a text', () => {
  assert.ok(technical('sudo apt update && sudo apt upgrade'));
  assert.ok(technical('ready && open'));
  assert.ok(!technical('Update it with apt: sudo apt update && sudo apt upgrade.'));
});

test('a translation keeps numbers, tags, names and code', () => {
  assert.equal(problem('Save {0} in <1>{1}</1>.', '<1>{1}</1>: {0} sichern.'), null);
  assert.match(problem('Save {0}.', 'Sichern.'), /needs the numbers \{0\}/);
  assert.match(problem('Save <1>now</1>.', 'Jetzt sichern.'), /needs the tags/);
  assert.match(problem('A <1>b</1> <2>c</2>', '<1>b<2></1>c</2>'), /wrong order/);
  assert.match(problem('Use {{input.name}}.', 'Nutze den Namen.'), /needs the names/);
  assert.match(
    problem('Run `codex login`.', 'Starte `codex anmelden`.'),
    /needs the code/,
  );
  assert.match(problem('Save', ' '), /empty/);
});

test('answers come back as an object or line by line', () => {
  assert.deepEqual(readAnswers('{"Save":"Sichern"}'), { Save: 'Sichern' });
  assert.deepEqual(
    readAnswers('{"en":"Save","to":"Sichern","as":"button"}\n{"en":"Open","to":""}\n'),
    { Save: 'Sichern' },
  );
  assert.throws(() => readAnswers('{"en":"Save","to":"a"}\nnope'), /Line 2/);
});

test('an answer names its text by the id or in English', () => {
  const messages = { Save: {}, Open: {} };
  assert.deepEqual(byMessage(messages, { [idOf('Save')]: 'Sichern', Open: 'Öffnen' }), [
    ['Save', 'Sichern'],
    ['Open', 'Öffnen'],
  ]);
  assert.deepEqual(byMessage(messages, { gone: 'Weg' }), [['gone', 'Weg']]);
});

test('four people get four shares that hold everything once', () => {
  const all = inWorkingOrder(readList('messages'));
  const parts = [1, 2, 3, 4].flatMap((one) => share(all, `${one}/4`));
  assert.equal(parts.length, all.length);
  assert.equal(new Set(parts.map(([text]) => text)).size, all.length);
});

test('a sentence that begins with an element is a text', () => {
  const seen = [];
  const code = 'const a = <p><b>Stay in control.</b> Review each step.</p>;';
  collectTs(code, 'src/x.tsx', { found: (text) => seen.push(text) });
  assert.deepEqual(seen, ['<1>Stay in control.</1> Review each step.']);
  assert.ok(technical('<div class="card">Hello there</div>'));
});

test('the list has every text with words that the build step takes from a page', () => {
  const list = readList('messages');
  const missing = [];
  const pages = readdirSync(join(ROOT, 'src'), { recursive: true }).filter(
    (file) => file.endsWith('.tsx') && !file.endsWith('.test.tsx'),
  );
  assert.ok(pages.length > 100);
  for (const file of pages) {
    const code = compile(readFileSync(join(ROOT, 'src', file), 'utf8'), file, {
      runtime: './x',
    });
    for (const [, text] of (code ?? '').matchAll(/\b__t\(("(?:[^"\\]|\\.)*")/g)) {
      const message = JSON.parse(text).replace(BEFORE, '').replace(AFTER, '');
      if (
        !Object.hasOwn(list, message) &&
        /\p{L}{3}/u.test(message.replace(/\{\{.*?\}\}/g, ''))
      )
        missing.push(`${file}: ${message}`);
    }
  }
  // Addresses, names of files and code in an empty field.
  const example = /: (?:\S+|\[\{.*\}\])$/;
  assert.deepEqual(
    missing.filter((one) => !example.test(one)),
    [],
  );
});

test('a number that holds a name is known by the code that fills it', () => {
  for (const code of [
    'workflow.name',
    'node.label ?? node.id',
    'nameOf(run)',
    'stepLabel(r.nodeId, node?.label)',
    "limiting.map((p) => p.name).join(', ')",
    'path.display()',
    '& folder',
    'self.app.name',
  ])
    assert.ok(givesName(code), code);
  for (const code of [
    'count',
    'name',
    'KINDS[kind].name',
    'deed.name',
    "name ?? 'A folder'",
    'setting.label',
    'errorMessage(err)',
    'plural(n)',
  ])
    assert.ok(!givesName(code), code);
});

test('messages.json lists every text of the source', () => {
  const all = collect();
  const kept = (name) => readFileSync(join(ROOT, `src/languages/${name}.json`), 'utf8');
  assert.ok(
    listed(all) === kept('messages') && listedNames(all) === kept('names'),
    'messages.json is out of date. Run: node scripts/languages.mjs collect',
  );
});

for (const [id, name] of Object.entries(LANGUAGES))
  test(`the ${name} list is whole and sorted`, () => {
    const list = readList(id);
    const { broken } = compare(readList('messages'), list);
    assert.deepEqual(broken, []);
    assert.equal(
      readFileSync(join(ROOT, `src/languages/${id}.json`), 'utf8'),
      written(list),
    );
  });

test('what is left out still exists in the source', () => {
  for (const [file, names] of entries()) {
    const code = readFileSync(join(ROOT, file), 'utf8');
    if (names === true) continue;
    for (const one of names)
      if (one instanceof RegExp) assert.ok(!one.global);
      else assert.ok(new RegExp(`\\b${one}\\b`).test(code), `${file} has no ${one}`);
  }
  for (const [file, list] of Object.entries(ALSO)) {
    const code = readFileSync(join(ROOT, file), 'utf8').toLowerCase();
    for (const text of list)
      for (const word of text.toLowerCase().match(/\p{L}{3,}/gu))
        assert.ok(code.includes(word), `${file} does not say ${word} any more`);
  }
});
