// The Mac half of the walk: talks to mac.swift, which has to be compiled first.
import { spawn, spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { until } from './page.mjs';

export async function mac(pid) {
  const program = process.env.APP_WALK_MAC;
  if (!program) throw new Error('Set APP_WALK_MAC to the compiled mac.swift');
  const helper = spawn(program, [String(pid)], { stdio: ['pipe', 'pipe', 'inherit'] });
  const waiting = [];
  let over = false;
  helper.once('exit', () => {
    over = true;
    for (const { reject } of waiting.splice(0)) reject(new Error('The Mac helper ended'));
  });
  createInterface({ input: helper.stdout }).on('line', (line) => {
    waiting.shift()?.resolve(JSON.parse(line));
  });
  const ask = (command) =>
    new Promise((resolve, reject) => {
      if (over) return reject(new Error('The Mac helper ended'));
      waiting.push({ resolve, reject });
      helper.stdin.write(command + '\n');
    });
  try {
    await until('the page of the app', 60, async () => {
      const seen = await ask('look');
      if (!seen.trusted) throw new Error('This program may not use Accessibility');
      return seen.web && seen.text !== '';
    });
  } catch (error) {
    helper.kill();
    throw error;
  }
  return {
    problems: [],
    look: () => ask('look'),
    press: async (name) => (await ask('press ' + name)).done,
    menu: async (name) => {
      if (!(await ask('menu ' + name)).done) throw new Error('No menu entry ' + name);
    },
    // A missing picture does not fail the walk.
    shot: (file) => {
      spawnSync('screencapture', ['-x', file], { timeout: 15_000 });
      return Promise.resolve();
    },
    close: () => helper.kill(),
  };
}
