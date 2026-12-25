// Stands in for the program `gh`. The truth is the test destination of the comparison
// (`comparison/destination.mjs`): what `gh pr comment` posts arrives there.
//
//   node gh-program.mjs <address of the destination> <folder> …arguments of gh
//
// In the folder it writes down every call (`calls.jsonl`). With a file `away` there it
// does not answer at all. With `away-after-a-loss` it stops to answer as soon as one
// answer was lost.
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

const [address, folder, ...args] = process.argv.slice(2);
const ME = 'reviewer';
const REPOSITORY = 'https://github.com/acme/shop';
const note = (file, value) =>
  appendFileSync(join(folder, file), `${JSON.stringify(value)}\n`);
/** When each comment was posted: the destination does not keep that. */
const times = () => {
  const file = join(folder, 'posted.jsonl');
  return existsSync(file)
    ? readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse)
    : [];
};

function fail(words) {
  process.stderr.write(`${words}\n`);
  process.exit(1);
}
async function ask(path, method = 'GET', body = undefined) {
  const response = await fetch(address + path, {
    method,
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
  return response.json();
}

mkdirSync(folder, { recursive: true });
note('calls.jsonl', { at: new Date().toISOString(), args });
if (existsSync(join(folder, 'away'))) fail('Post: i/o timeout');

const what = args.slice(0, 2).join(' ');
if (args[0] === '--version') {
  console.log('gh version 2.80.0 (2026-01-01)');
} else if (what === 'auth status') {
  console.log(`github.com\n  ✓ Logged in to github.com account ${ME} (keyring)`);
} else if (what === 'pr view') {
  const { version } = await ask('/change');
  const { comments } = await ask('/comments');
  const posted = times();
  console.log(
    JSON.stringify({
      number: Number(args[2]),
      title: 'Free shipping',
      state: 'OPEN',
      author: { login: 'ana' },
      headRefName: 'shipping',
      baseRefName: 'main',
      headRefOid: version.repeat(40),
      url: `${REPOSITORY}/pull/${args[2]}`,
      isDraft: false,
      reviewRequests: [],
      reviews: [],
      labels: [],
      files: [{ path: 'shipping.py', additions: 5, deletions: 0 }],
      comments: comments.map(({ id, text }) => ({
        id: `IC_${id}`,
        author: { login: ME },
        viewerDidAuthor: true,
        url: `${REPOSITORY}/pull/${args[2]}#issuecomment-${id}`,
        body: text,
        createdAt: posted[id - 1],
      })),
    }),
  );
} else if (what === 'pr diff') {
  const { file } = await ask('/change');
  const lines = file.trimEnd().split('\n');
  console.log(
    [
      'diff --git a/shipping.py b/shipping.py',
      'new file mode 100644',
      '--- /dev/null',
      '+++ b/shipping.py',
      `@@ -0,0 +1,${lines.length} @@`,
      ...lines.map((line) => `+${line}`),
    ].join('\n'),
  );
} else if (what === 'pr comment') {
  const text = args[args.indexOf('--body') + 1];
  note('posted.jsonl', new Date().toISOString());
  try {
    const { id } = await ask('/comments', 'POST', { text });
    console.log(`${REPOSITORY}/pull/${args[2]}#issuecomment-${id}`);
  } catch {
    // It arrived, but nobody learns it here.
    if (existsSync(join(folder, 'away-after-a-loss')))
      writeFileSync(join(folder, 'away'), '');
    fail('Post: i/o timeout');
  }
} else {
  fail('HTTP 404: Not Found');
}
