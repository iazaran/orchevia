import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mainChecks } from './ci-main.mjs';

const before = 'a'.repeat(40);
const after = 'b'.repeat(40);
const head = 'c'.repeat(40);
const tree = 'd'.repeat(40);
const repo = 'example/project';
const marker = `PR 43 on ${before} tested ${tree}`;

function fixture() {
  const run = (event, head_sha, id) => ({
    id,
    head_sha,
    event,
    status: 'completed',
    conclusion: 'success',
    path: '.github/workflows/ci.yml',
    head_repository: { full_name: repo },
  });
  const job = (name, steps = []) => ({
    name,
    run_id: 2,
    head_sha: head,
    status: 'completed',
    conclusion: 'success',
    steps: steps.map((name) => ({ name, conclusion: 'success' })),
  });
  const jobs = [
    job('CI result'),
    job('Detect changed inputs', [marker]),
    job('Frontend (format · lint · typecheck · tests · build)', [
      'Run pnpm lint',
      'Run pnpm typecheck',
      'Run pnpm test',
      'Run pnpm build',
      'Lint workflow changes',
      'Run pnpm version:check',
      'Run pnpm format:check',
      'Run pnpm test:delivery',
      'Check public documentation',
    ]),
    job('Rust (fmt · clippy · tests)', [
      'Rust 20260911beef',
      'Run cargo fmt --all -- --check',
      'Run cargo clippy -p orchevia-core --locked --all-targets -- -D warnings',
      'Run cargo test -p orchevia-core --locked',
    ]),
    job('Desktop Linux (compile · tests)', [
      'Rust 20260911beef',
      'Run cargo test -p orchevia --locked --all-targets',
    ]),
    job('Desktop macOS (package)', [
      'Rust 20260911beef',
      'Rehearse signing and notarization',
      'Process-tree cleanup tests',
      'Build and package macOS',
      'Run bash scripts/verify-macos-app.sh target/aarch64-apple-darwin/release/bundle --use "$RUNNER_TEMP/orchevia-walk"',
    ]),
    job('Desktop macOS 26 (launch)', [
      'Run bash scripts/verify-macos-app.sh bundle --use "$RUNNER_TEMP/orchevia-walk"',
    ]),
  ];
  const previous = run('push', before, 1);
  const current = run('pull_request', head, 2);
  const pr = {
    number: 43,
    merged_at: '2026-12-30',
    merge_commit_sha: after,
    base: { ref: 'main', repo: { full_name: repo } },
    head: { sha: head, repo: { full_name: repo } },
  };
  const replies = {
    [`commits/${after}/pulls?per_page=2`]: [pr],
    [`git/commits/${head}`]: { tree: { sha: tree } },
    [`actions/workflows/ci.yml/runs?event=push&head_sha=${before}&branch=main&per_page=1`]:
      { total_count: 1, workflow_runs: [previous] },
    [`actions/workflows/ci.yml/runs?event=pull_request&head_sha=${head}&per_page=1`]: {
      total_count: 1,
      workflow_runs: [current],
    },
    'actions/runs/2/jobs?filter=latest&per_page=100': { total_count: jobs.length, jobs },
  };
  const state = {
    event: {
      before,
      after,
      ref: 'refs/heads/main',
      forced: false,
      created: false,
      deleted: false,
    },
    rustKey: '20260911beef',
    caches: 'true',
    checkout: `${after}\n${before}\n${tree}\n`,
    changed: 'scripts/ci-main.mjs',
    pr,
    previous,
    current,
    jobs,
    replies,
  };
  state.check = () =>
    mainChecks(state.event, {
      repo,
      caches: state.caches,
      rustKey: state.rustKey,
      log: () => {},
      git: (args) => (args[0] === 'rev-parse' ? state.checkout : state.changed + '\0'),
      api: (path) => {
        if (!(path in replies)) throw new Error('No API response');
        return replies[path];
      },
    });
  return state;
}

const full = {
  reused: false,
  frontend: true,
  workflows: true,
  rust: true,
  desktop: true,
  macos: true,
};

test('only a successful PR on the same main base, PR head tree and tested tree can be reused', () => {
  const state = fixture();
  assert.equal(state.check().reused, true);
  for (const [key, value] of Object.entries(state.check())) {
    if (key !== 'reused') assert.equal(value, false);
  }
  state.changed = 'README.md';
  for (const job of state.jobs.slice(3)) job.conclusion = 'skipped';
  assert.equal(state.check().reused, true);
  state.changed = 'src-tauri/src/main.rs';
  assert.deepEqual(state.check(), full);
});

test('cache misses, toolchain settings and lock changes always warm main', () => {
  for (const changed of [
    'Cargo.lock',
    'pnpm-lock.yaml',
    'src-tauri/Cargo.toml',
    'rust-toolchain',
    'rust-toolchain.toml',
    'nested/yarn.lock',
    '',
  ]) {
    const state = fixture();
    state.changed = changed;
    assert.deepEqual(state.check(), full, changed);
  }
  for (const caches of ['false', '', undefined]) {
    const state = fixture();
    state.caches = caches;
    assert.deepEqual(state.check(), full);
  }
});

test('every failed lookup, unexpected merge, or stale or incomplete check runs all jobs', () => {
  for (const path of Object.keys(fixture().replies)) {
    const state = fixture();
    delete state.replies[path];
    assert.deepEqual(state.check(), full, path);
  }
  for (const change of [
    (s) => (s.event.ref = 'refs/heads/other'),
    (s) => (s.event.forced = true),
    (s) => delete s.event.created,
    (s) => (s.rustKey = '20260921cafe'),
    (s) => (s.rustKey = ''),
    (s) => (s.checkout = `${after}\n${head}\n${tree}`),
    (s) => (s.replies[`commits/${after}/pulls?per_page=2`] = []),
    (s) => s.replies[`commits/${after}/pulls?per_page=2`].push(s.pr),
    (s) => (s.replies[`git/commits/${head}`].tree.sha = before),
    (s) => (s.pr.base.ref = 'other'),
    (s) => (s.pr.head.repo.full_name = 'fork/project'),
    (s) => (s.pr.merge_commit_sha = head),
    (s) => (s.pr.merged_at = null),
    (s) => s.pr.number++,
    (s) => (s.previous.conclusion = 'cancelled'),
    (s) => (s.current.head_sha = before),
    (s) => (s.current.path = '.github/workflows/fake.yml'),
    (s) => (s.current.event = 'push'),
    (s) => (s.current.status = 'in_progress'),
    (s) => (s.current.conclusion = 'failure'),
    (s) => (s.jobs[0].name = 'Another result'),
    (s) => (s.jobs[0].name = 'CI result (other workflow)'),
    (s) => (s.jobs[0].head_sha = before),
    (s) => s.jobs[0].run_id++,
    (s) => (s.jobs[1].steps[0].name = marker.replace(tree, before)),
    (s) => (s.jobs[1].steps[0].name = marker.replace(before, tree)),
    (s) => (s.jobs[2].steps[2].conclusion = 'skipped'),
    (s) => s.jobs[2].steps.pop(),
    (s) => s.jobs[3].steps.pop(),
    (s) => s.jobs[4].steps.pop(),
    (s) => s.jobs[6].steps.pop(),
    (s) => s.jobs.pop(),
  ]) {
    const state = fixture();
    change(state);
    assert.deepEqual(state.check(), full, change.toString());
  }
  for (let i = 0; i < fixture().jobs.length; i++) {
    const state = fixture();
    state.jobs[i].conclusion = 'skipped';
    assert.deepEqual(state.check(), full, state.jobs[i].name);
  }
});
