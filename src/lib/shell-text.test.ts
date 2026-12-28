import { describe, expect, it } from 'vitest';
import { largeDraft } from '../test/large-draft';
import { readShell } from './shell-text';

const runs = (script: string): string[] => readShell(script).runs;
const lines = (...all: string[]): string => all.join('\n');

describe('the programs of a script', () => {
  it.each<[string, string, string[]]>([
    [
      'one after another',
      'git fetch; npm ci && gh pr list || curl x | jq .',
      ['git', 'npm', 'gh', 'curl', 'jq'],
    ],
    ['in the background', 'docker compose up & node a.mjs', ['docker', 'node']],
    [
      'a line that goes on',
      'curl -fsS \\\n  -o out \\\n  url | \\\n  jq .',
      ['curl', 'jq'],
    ],
    ['values', 'key=1 dir="a b" list=(npm run) list+=(x)\nn[2]=git', []],
    ['a value for one command', 'CI=1 NODE_ENV=test npm test', ['npm']],
    ['a remark', '# git push\ngh pr list # then docker', ['gh']],
    ['a sign that is no remark', 'echo a#b ${#list[@]} $#; git log', ['git']],
    ['a function before its use', 'say() { echo "$*"; }\nsay hello; git log', ['git']],
    [
      'a function after its use',
      'main() { step; }\nstep () {\n  gh pr list\n}\nmain',
      ['gh'],
    ],
    [
      'the word function',
      'function step { npm ci; }\nfunction other() { step; }\nother',
      ['npm'],
    ],
    ['an alias', "alias dc='docker compose'\ndc up", []],
    [
      'words of the shell',
      'if git diff --quiet; then npm ci; elif gh auth status; then :; else exit 1; fi',
      ['git', 'npm', 'gh'],
    ],
    [
      'loops',
      lines(
        'for d in git npm; do',
        '  continue',
        'done',
        'while read -r line; do docker ps; break; done',
        'until curl x; do sleep 1; done',
      ),
      ['docker', 'curl'],
    ],
    ['a loop that counts', 'for ((i = 0; i < 3; i++)); do npm test; done', ['npm']],
    [
      'a choice',
      lines(
        'case "$name" in',
        '  git | npm) ;;',
        '  (docker) gh pr list ;;&',
        '  *) curl x',
        'esac',
        'jq . a',
      ),
      ['gh', 'curl', 'jq'],
    ],
    [
      'builtins',
      'mapfile -t a; declare -A b; shopt -s x; set -e; trap "git x" EXIT; getopts a b; printf -v c x',
      [],
    ],
    [
      'comparisons',
      '[[ $a =~ ^(git|npm)$ && b < docker ]] && gh x; [ git = npm ] || node x; ((a > 1)) && jq x',
      ['gh', 'node', 'jq'],
    ],
    ['groups', '{ git a; npm b; } | (cd x && docker c)', ['git', 'npm', 'docker']],
    [
      'text of another language',
      lines(
        "jq -r '",
        '  def text:',
        '    if type == "object" then map(text) else . end;',
        "  text | select(.a)' a",
      ),
      ['jq'],
    ],
    [
      'a question for a service',
      lines(
        "query='",
        'query($a: Int!) {',
        '  repository(id: $a) { name }',
        "}'",
        'gh api graphql -f query="$query"',
      ),
      ['gh'],
    ],
    [
      'a longer text',
      lines(
        'cat <<EOF >x',
        'npm install',
        'by $(git config user.name) and `whoami; gh x`',
        'EOF',
        'docker ps',
      ),
      ['git', 'gh', 'docker'],
    ],
    [
      'a longer text as it is',
      lines(
        "python3 - <<'PY' | jq .",
        'import json',
        'print("$(git x)")',
        'PY',
        'cat <<-\\END',
        '\tnpm x',
        '\tEND',
        'gh x',
      ),
      ['python3', 'jq', 'gh'],
    ],
    [
      'two longer texts',
      lines('diff <(cat <<A) - <<B', 'npm', 'A', 'docker', 'B', 'git x'),
      ['git'],
    ],
    ['a short text', 'jq . <<<"npm test"', ['jq']],
    [
      'a command in a value',
      'a="$(git log | head)" b=`npm bin` c=$((1 + $(docker ps | wc -l)))',
      ['git', 'npm', 'docker'],
    ],
    [
      'a command as a file',
      'mapfile -t a < <(git log)\ncomm <(gh a) >(jq b)',
      ['git', 'gh', 'jq'],
    ],
    [
      'a command as a usual value',
      '"${EDITOR:-$(git var GIT_EDITOR)}" x; echo "${a:-npm} ${b//\\}/x}"',
      ['git'],
    ],
    [
      'where it writes',
      '2>/dev/null git x >out 2>&1; &>log npm x; docker x >& y',
      ['git', 'npm', 'docker'],
    ],
    ['env', 'env -u HOME A=1 B="$x" node a.js; env', ['node']],
    ['sudo', 'sudo -u me -E apt-get update', ['sudo', 'apt-get']],
    ['xargs', 'ls | xargs -0 -n 1 -I {} gh pr view {}; ls | xargs', ['gh']],
    [
      'timeout',
      'timeout -k 5 "$limit" npm test; timeout --foreground 5m docker ps',
      ['timeout', 'npm', 'docker'],
    ],
    [
      'nohup, nice and exec',
      'nohup nice -n 5 node a.js; exec -a name docker run; exec >log',
      ['node', 'docker'],
    ],
    ['command', 'command git x; command -p npm x', ['git', 'npm']],
    ['time', 'time npm test; ! docker ps', ['npm', 'docker']],
    ['a name in quotes', '"git" log', ['git']],
    [
      'a name that is only known in the run',
      '"$tool" x; $(which git) x; {{input.tool}} x; ./run.sh; "$dir/run" x',
      [],
    ],
    [
      'Windows line ends',
      'npm ci\r\ngit log\r\ncat <<EOF\r\ndocker\r\nEOF\r\n',
      ['npm', 'git'],
    ],
  ])('%s', (_, script, expected) => {
    expect(runs(script)).toEqual(expected);
  });

  it('are not needed when the script only asks for them', () => {
    const { runs, asks } = readShell(
      'command -v codex >/dev/null || exit 1\nif which docker; then type -P gh; fi\nhash -r "$x" jq',
    );
    expect(runs).toEqual([]);
    expect(asks).toEqual(['codex', 'docker', 'gh', 'jq']);
  });

  it.each([
    ['source', 'git x\nsource .venv/bin/activate\npytest', ['git']],
    ['a dot', '. "$NVM_DIR/nvm.sh"\nnvm use', []],
    ['source at the end', 'main() { gh x; thing; }\ngit x\nsource lib.sh\nmain', ['git']],
    ['eval', 'eval "$(direnv hook bash)"\nthing', ['direnv']],
    ['another path', 'export PATH="$PWD/bin:$PATH"\nthing', []],
    ['another path for one command', 'PATH=./bin thing', []],
  ])('are not guessed after %s', (_, script, expected) => {
    expect(runs(script)).toEqual(expected);
  });

  it.each([
    ['a quote', "git x\necho 'a"],
    ['a double quote', 'git x\necho "a'],
    ['a command', 'git x\necho $(npm'],
    ['a bracket', 'git x )'],
    ['a longer text', 'git x\ncat <<EOF\nnpm x'],
    ['a choice', 'git x\ncase $a in b) npm x'],
    ['a value', 'git x\necho ${a'],
    ['too many levels', `git x\n${'$('.repeat(5000)}`],
    ['too many groups', `git x\n${'('.repeat(50000)}`],
    ['too many lists', `git x\n${'a=('.repeat(50000)}`],
  ])('say nothing when %s has no end', (_, script) => {
    expect(readShell(script)).toEqual({
      runs: [],
      asks: [],
      reads: [],
      writes: [],
      makes: [],
    });
  });

  it('are not needed when the script goes on without them', () => {
    expect(runs('if command -v gh; then gh x; fi\nwhich jq && jq . a\ngit x')).toEqual([
      'git',
    ]);
    expect(runs('command -v gh || exit 1\ngh x')).toEqual(['gh']);
  });

  it('are found behind a function that starts what it gets', () => {
    expect(
      runs(
        'step() {\n  local title="$1"\n  shift\n  { echo "$title"; }\n  "$@" || exit 1\n}\nstep "Test it" npm test\nstep "Say it" echo done\nstep "$title" "$tool"',
      ),
    ).toEqual(['npm']);
    expect(runs('run() ( "$@" )\nrun docker ps\nsay() { echo "$@"; }\nsay gh x')).toEqual(
      ['docker'],
    );
  });

  it('are the real ones in long scripts, also when these break off', () => {
    const real = ['curl', 'docker', 'gh', 'git', 'jq', 'npm'];
    const found = new Set<string>();
    for (const { config } of largeDraft('a', 'b').workflow.nodes) {
      const script = config.args?.[1] ?? '';
      const all = script.split('\n');
      for (const name of runs(script)) found.add(name);
      for (let end = 1; end < all.length; end += 1)
        for (const name of runs(all.slice(0, end).join('\n')))
          expect(real).toContain(name);
    }
    expect([...found].sort()).toEqual(real);
  });
});

describe('the files of a script', () => {
  const files = (script: string): [string[], string[]] => {
    const { reads, writes } = readShell(script);
    return [reads, writes];
  };
  it.each<[string, string, string[], string[]]>([
    [
      'reads and writes',
      'jq . a.json <b.json >c.json 2>>d.txt',
      ['a.json', 'b.json'],
      ['c.json', 'd.txt'],
    ],
    [
      'programs that write',
      'x | tee -a a.md; touch b.md; cp c.md d.md; curl -o e.zip --output=f.pdf u',
      ['c.md'],
      ['a.md', 'b.md', 'd.md', 'e.zip', 'f.pdf'],
    ],
    [
      'its own files',
      'npm x >out.json; jq . out.json; jq . in.json >in.json',
      ['in.json'],
      ['out.json', 'in.json'],
    ],
    [
      'words that are no files',
      'echo a.md; printf b.md; rm c.md; git commit -m "see d.md"; curl https://x.example/e.json',
      [],
      [],
    ],
    [
      'a file that must be there',
      'test -f a.json\n[ -s b.json ] || exit 1',
      ['a.json', 'b.json'],
      [],
    ],
    [
      'a question',
      'if [ -f a.json ]; then npm ci; fi\n[ -f b.json ] && npm ci\n[ ! -f c.json ] || exit 1',
      [],
      [],
    ],
    [
      'another folder',
      'cat a.md\ncd web && cat b.md /tmp/c.md >d.md',
      ['a.md', '/tmp/c.md'],
      [],
    ],
    ['functions of the script', 'say() { echo "$1"; }\nsay a.md >b.md', [], ['b.md']],
  ])('%s', (_, script, reads, writes) => {
    expect(files(script)).toEqual([reads, writes]);
  });

  it('have a name also when their folder is only known in the run', () => {
    const { reads, writes, makes } = readShell(
      'cat "$dir/a.md" >"$dir/plan.md"; x >"$name.md"; x >.work/{{input.key}}/b.json; cat plan.md',
    );
    expect([reads, writes]).toEqual([[], []]);
    expect(makes).toEqual(['plan.md', 'b.json']);
  });

  it('are another one in another folder', () => {
    const { reads } = readShell(
      'echo ok >out/report.json; cat in/report.json ./out/report.json out/../out/report.json',
    );
    expect(reads).toEqual(['in/report.json']);
  });
});
