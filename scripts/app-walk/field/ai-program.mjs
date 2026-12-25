// Stands in for Claude Code and Codex: a file says what it answers to which words. It
// never thinks and never leaves this computer. Every question is written down.
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const [name, folder, ...args] = process.argv.slice(2);
const print = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);
const note = (file, more) =>
  appendFileSync(join(folder, file), `${JSON.stringify({ name, args, ...more })}\n`);

/** Who is signed in, and which models there are. */
const MODELS = {
  claude: {
    account: { apiProvider: 'firstParty', subscriptionType: 'pro' },
    models: [{ value: 'default', displayName: 'Default', supportsEffort: false }],
  },
  codex: [
    { requiresOpenaiAuth: true, account: { type: 'chatgpt', planType: 'plus' } },
    { data: [{ model: 'stand-in', isDefault: true, hidden: false }] },
  ],
};

async function introduce() {
  for await (const line of createInterface({ input: process.stdin })) {
    const asked = JSON.parse(line);
    if (asked.type === 'control_request')
      print({
        type: 'control_response',
        response: {
          subtype: 'success',
          request_id: asked.request_id,
          response: MODELS.claude,
        },
      });
    if (asked.id !== undefined)
      print({ id: asked.id, result: asked.id === 0 ? {} : MODELS.codex[asked.id - 1] });
  }
}

async function answer() {
  let question = '';
  for await (const part of process.stdin) question += part;
  const file = join(folder, 'answers.json');
  const answers = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : [];
  const found = answers.find(
    (one) =>
      (one.who === undefined || one.who === name) &&
      one.to.every((words) => question.includes(words)),
  );
  note('questions.jsonl', { question, answer: found?.says ?? null });
  const failed = found === undefined;
  const says = failed ? 'The stand-in has no answer to this.' : found.says;
  if (name === 'codex' && args.includes('--json')) {
    print({ type: 'thread.started', thread_id: '00000000-0000-4000-8000-000000000001' });
    print({ type: 'item.completed', item: { type: 'agent_message', text: says } });
    print(
      failed
        ? { type: 'turn.failed', error: { message: says } }
        : { type: 'turn.completed', usage: { input_tokens: 100, output_tokens: 20 } },
    );
  } else if (args.includes('stream-json')) {
    const session_id = '00000000-0000-4000-8000-000000000002';
    print({ type: 'system', subtype: 'init', session_id });
    print({
      type: 'result',
      subtype: failed ? 'error_during_execution' : 'success',
      is_error: failed,
      result: says,
      session_id,
      total_cost_usd: 0.01,
      usage: { input_tokens: 100, output_tokens: 20 },
    });
  } else console.log(says);
  process.exitCode = failed ? 1 : 0;
}

// Orchevia takes the newest of several, also one that is part of another app on this
// computer. This one has to win, so that no real AI is ever asked.
if (args.includes('--version'))
  console.log(name === 'claude' ? '999.0.0 (Claude Code)' : 'codex-cli 999.0.0');
else if (args.includes('--help')) console.log('  exec  --print');
else if (args.includes('app-server') || args.includes('--input-format'))
  await introduce();
else if (args.includes('-p') || args.includes('exec')) await answer();
else note('other-calls.jsonl', {});
