// A squash merge changes the commit ID. Reuse checks only when the PR head,
// the merge ref that actually ran them and this main checkout all agree.
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { changedPaths, classifyChanges } from './ci-changes.mjs';

const sha = /^[a-f0-9]{40}$/;
const cacheInput =
  /(^|\/)(?:[^/]*\.lock|[^/]*-lock\.(?:yaml|json)|rust-toolchain(?:\.toml)?|Cargo\.toml)$/;

function requireMatch(ok, reason) {
  if (!ok) throw new Error(reason);
}

function successfulRun(api, repo, event, head) {
  const branch = event === 'push' ? '&branch=main' : '';
  const {
    total_count,
    workflow_runs: [run],
  } = api(
    `actions/workflows/ci.yml/runs?event=${event}&head_sha=${head}${branch}&per_page=1`,
  );
  requireMatch(
    total_count === 1 &&
      Number.isSafeInteger(run.id) &&
      run.event === event &&
      run.path === '.github/workflows/ci.yml' &&
      run.head_sha === head &&
      run.head_repository.full_name === repo &&
      run.status === 'completed' &&
      run.conclusion === 'success',
    `No unique successful ${event} CI run`,
  );
  return run;
}

function checkJobs(jobs, run, marker, changes, rustKey) {
  const passed = (name) => {
    const matches = jobs.filter(
      (job) =>
        job.name === name || (name !== 'CI result' && job.name.startsWith(name + ' (')),
    );
    const [job] = matches;
    requireMatch(
      matches.length === 1 &&
        job.run_id === run.id &&
        job.head_sha === run.head_sha &&
        job.status === 'completed' &&
        job.conclusion === 'success',
      `Missing successful ${name}`,
    );
    return job.steps;
  };
  const step = (steps, name) =>
    requireMatch(
      steps.some((s) => s.name === name && s.conclusion === 'success'),
      `Missing successful ${name}`,
    );
  passed('CI result');
  step(passed('Detect changed inputs'), marker);
  const ui = passed('Frontend');
  for (const name of [
    'Run pnpm version:check',
    'Run pnpm format:check',
    'Run pnpm test:delivery',
    'Check public documentation',
  ])
    step(ui, name);
  if (changes.workflows) step(ui, 'Lint workflow changes');
  if (changes.frontend) {
    for (const cmd of ['lint', 'typecheck', 'test']) step(ui, `Run pnpm ${cmd}`);
  }
  if (changes.frontend || changes.desktop) step(ui, 'Run pnpm build');
  // The cache can have been refreshed by another main run since PR testing.
  const compiler = 'Rust ' + rustKey;
  if (changes.rust) {
    const rust = passed('Rust');
    step(rust, compiler);
    step(rust, 'Run cargo fmt --all -- --check');
    step(rust, 'Run cargo clippy -p orchevia-core --locked --all-targets -- -D warnings');
    step(rust, 'Run cargo test -p orchevia-core --locked');
  }
  if (changes.desktop) {
    const desktop = passed('Desktop Linux');
    step(desktop, compiler);
    step(desktop, 'Run cargo test -p orchevia --locked --all-targets');
  }
  if (changes.macos) {
    const mac = passed('Desktop macOS');
    step(mac, compiler);
    step(mac, 'Rehearse signing and notarization');
    step(mac, 'Process-tree cleanup tests');
    step(mac, 'Build and package macOS');
    step(
      mac,
      'Run bash scripts/verify-macos-app.sh target/aarch64-apple-darwin/release/bundle --use "$RUNNER_TEMP/orchevia-walk"',
    );
    step(
      passed('Desktop macOS 26'),
      'Run bash scripts/verify-macos-app.sh bundle --use "$RUNNER_TEMP/orchevia-walk"',
    );
  }
}

export function mainChecks(
  event,
  { repo, caches, rustKey, api, git, log = console.log },
) {
  try {
    const { before, after } = event;
    requireMatch(
      event.ref === 'refs/heads/main' &&
        sha.test(before) &&
        sha.test(after) &&
        event.forced === false &&
        event.created === false &&
        event.deleted === false &&
        before !== after,
      'Not a regular main push',
    );
    const [head, parent, tree] = git(['rev-parse', 'HEAD', 'HEAD^1', 'HEAD^{tree}'])
      .trim()
      .split('\n');
    requireMatch(
      after === head && before === parent && sha.test(tree),
      'Unexpected main history',
    );
    const files = changedPaths('push', event, git);
    requireMatch(
      files.length && !files.some((path) => cacheInput.test(path)),
      'Cache inputs changed or no diff',
    );
    requireMatch(
      caches === 'true' && /^[0-9a-f]{12}$/.test(rustKey),
      'Missing exact Rust caches or compiler',
    );

    const prs = api(`commits/${after}/pulls?per_page=2`);
    const [pr] = prs;
    requireMatch(
      prs.length === 1 &&
        Number.isSafeInteger(pr.number) &&
        pr.merged_at &&
        pr.merge_commit_sha === after &&
        pr.base.ref === 'main' &&
        pr.base.repo.full_name === repo &&
        pr.head.repo.full_name === repo &&
        sha.test(pr.head.sha),
      'No unique matching merged PR',
    );
    requireMatch(
      api(`git/commits/${pr.head.sha}`).tree.sha === tree,
      'The PR head tree differs from main',
    );
    // A cancelled earlier main run must not disappear behind a later small PR.
    successfulRun(api, repo, 'push', before);
    const run = successfulRun(api, repo, 'pull_request', pr.head.sha);
    const { jobs, total_count } = api(
      `actions/runs/${run.id}/jobs?filter=latest&per_page=100`,
    );
    requireMatch(total_count === jobs.length, 'Incomplete CI job list');
    checkJobs(
      jobs,
      run,
      `PR ${pr.number} on ${before} tested ${tree}`,
      classifyChanges(files),
      rustKey,
    );
    log(`Reusing PR #${pr.number} CI run ${run.id} for tree ${tree}`);
    return { reused: true, ...classifyChanges([]) };
  } catch (error) {
    log('Running full main CI.', String(error).split('\n')[0]);
    return {
      reused: false,
      frontend: true,
      workflows: true,
      rust: true,
      desktop: true,
      macos: true,
    };
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const repo = process.env.GITHUB_REPOSITORY;
  const checks = mainChecks(
    JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8')),
    {
      repo,
      caches: process.env.HAVE_CACHES,
      rustKey: process.env.RUST_KEY,
      git: (args) => execFileSync('git', args, { encoding: 'utf8' }),
      api: (path) =>
        JSON.parse(
          execFileSync('gh', ['api', `repos/${repo}/${path}`], {
            encoding: 'utf8',
            timeout: 15000,
          }),
        ),
    },
  );
  for (const [name, value] of Object.entries(checks))
    appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${value}\n`);
}
