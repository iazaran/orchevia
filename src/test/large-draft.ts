/**
 * A made-up draft of the size that an AI writes for real work: 19 steps, 8 of
 * them with an AI, and scripts that have everything a shell can hold. A shop
 * with two repositories takes a ticket from its text to a review by people.
 */
import type { GenerationPreview } from '../lib/generation';
import {
  createEmptyWorkflow,
  type NodeConfig,
  type NodeKind,
  type WorkflowNode,
} from '../lib/workflow';

const READ = String.raw`set -euo pipefail
: "\${TRACKER_URL:?Set TRACKER_URL}" "\${TRACKER_TOKEN:?Set TRACKER_TOKEN}"
key="{{input.ticket}}"
dir=".work/$key"
mkdir -p "$dir"
fail() { echo "ERROR: $*" >&2; exit 1; }
[[ "$key" =~ ^[A-Z]+-[0-9]+$ ]] || fail "Not a ticket: $key"
# The token goes in through a file, so that it is never in a command line.
curl -fsS -K - "$TRACKER_URL/api/issues/$key" >"$dir/ticket.json" <<EOF
header = "Authorization: Bearer $TRACKER_TOKEN"
EOF
jq -r '
  def text:
    if type == "object" then (.content // []) | map(text) | join("\n")
    else . end;
  "# " + .key + " " + .fields.summary,
  "",
  (.fields.description | text),
  (.fields.comments[]? | "## " + .author + "\n" + (.body | text))
' "$dir/ticket.json" >"$dir/ticket.md"
cat "$dir/ticket.md"`;

const WORKTREES = String.raw`set -euo pipefail
key="{{input.ticket}}"
plan=".work/$key/plan.md"
root="$(git rev-parse --show-toplevel)"
say() { printf '%s\n' "$*"; }
fail() { say "ERROR: $*" >&2; exit 1; }
[ -s "$plan" ] || fail "There is no plan"
mapfile -t repos < <(sed -n 's/^Repository: *//p' "$plan" | sort -u)
[ "\${#repos[@]}" -gt 0 ] || fail "The plan names no repository"
for name in "\${repos[@]}"; do
  case "$name" in
    shop-web | shop-api) ;;
    *) fail "Unknown repository: $name" ;;
  esac
  d="$root/$name"
  branch="feature/$key"
  [ -d "$d/.git" ] || { say "skip $name"; continue; }
  git -C "$d" fetch --quiet origin
  if git -C "$d" show-ref --verify --quiet "refs/heads/$branch"; then
    git -C "$d" worktree add "$d-$key" "$branch"
  else
    git -C "$d" worktree add -b "$branch" "$d-$key" origin/main
  fi
done
while IFS= read -r line; do
  n=$((\${n:-0} + 1))
  say "$n $line"
done <"$plan"
cat >".work/$key/state.json" <<'JSON'
{
  "round": 0,
  "status": "started",
  "next": "write the code"
}
JSON`;

const TESTS = String.raw`set -uo pipefail
key="{{input.ticket}}"
status=0
step() {
  local title="$1"
  shift
  echo "== $title"
  "$@" || status=1
}
for d in ../*-"$key"; do
  [ -d "$d" ] || continue
  (
    cd "$d" || exit 1
    if [ -f package.json ]; then
      step "Install" npm ci
      step "Lint" npm run lint
      step "Test" npm test -- --run
    fi
    if [ -f compose.yml ]; then
      step "Start" docker compose up -d db
      docker compose exec -T app php artisan test
    fi
  ) || status=1
done
if [ "$status" -eq 0 ]; then echo "PASSED"; else echo "FAILED"; fi
exit "$status"`;

const PUSH = String.raw`set -euo pipefail
key="{{input.ticket}}"
title="$(head -n 1 ".work/$key/ticket.md" | sed 's/^# //')"
body="$(mktemp)"
trap 'rm -f "$body"' EXIT
{
  echo "## What changed"
  sed -n '/^## Summary/,/^## /p' ".work/$key/plan.md"
  echo
  echo "Ticket: $key"
} >"$body"
for d in ../*-"$key"; do
  branch="$(git -C "$d" branch --show-current)"
  git -C "$d" push -u origin "$branch"
  url="$(cd "$d" && gh pr view --json url --jq .url 2>/dev/null || true)"
  if [ -z "$url" ]; then
    url="$(cd "$d" && gh pr create --title "$title" --body-file "$body")"
  fi
  echo "$url" | tee -a ".work/$key/prs.txt"
done`;

const WAIT = String.raw`set -euo pipefail
key="{{input.ticket}}"
query='
query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      reviewThreads(first: 100) {
        nodes { id isResolved comments(first: 5) { nodes { author { login } body path } } }
      }
    }
  }
}'
deadline=$((SECONDS + 1800))
open=0
while read -r url; do
  number="\${url##*/}"
  until gh pr checks "$url" --json name,state |
    jq -e 'map(select(.name == "review-bot")) | all(.state == "SUCCESS")' >/dev/null; do
    if ((SECONDS > deadline)); then
      echo "The bot did not answer in time"
      break
    fi
    sleep 30
  done
  gh api graphql -f query="$query" -F owner=example -F name=shop-web -F number="$number" |
    jq '[.data.repository.pullRequest.reviewThreads.nodes[]
      | select(.isResolved | not)
      | {id, body: .comments.nodes[0].body}]' >".work/$key/comments-$number.json"
  count="$(jq length ".work/$key/comments-$number.json")"
  open=$((open + count))
done <".work/$key/prs.txt"
echo "OPEN=$open"`;

const REVIEWERS = String.raw`set -euo pipefail
key="{{input.ticket}}"
declare -A people=([shop-web]="alex-example" [shop-api]="sam-example")
while read -r url; do
  repo="$(basename "$(dirname "$(dirname "$url")")")"
  who="\${people[$repo]:-}"
  [ -n "$who" ] && gh pr edit "$url" --add-reviewer "$who"
done <".work/$key/prs.txt"
if command -v notify-send >/dev/null; then notify-send "Reviewers asked for $key"; fi`;

const MOVE = String.raw`set -euo pipefail
: "\${TRACKER_URL:?Set TRACKER_URL}" "\${TRACKER_TOKEN:?Set TRACKER_TOKEN}"
key="{{input.ticket}}"
id="$(
  printf 'header = "Authorization: Bearer %s"' "$TRACKER_TOKEN" |
    curl -fsS -K - "$TRACKER_URL/api/issues/$key/transitions" |
    jq -r '.transitions[] | select(.name == "In review") | .id'
)"
[ -n "$id" ] || { echo "The status is not there" >&2; exit 1; }
jq -n --arg id "$id" '{transition: {id: $id}}' |
  curl -fsS -X POST -H 'Content-Type: application/json' -d @- "$TRACKER_URL/api/issues/$key/transitions"`;

/** In a raw text, `\${` keeps its backslash. */
const bash = (script: string): NodeConfig => ({
  executable: 'bash',
  args: ['-c', script.replaceAll('\\${', '${')],
});

const says = (left: string, right: string): NodeConfig => ({
  condition: { logic: 'and', clauses: [{ left, op: 'contains', right }] },
  maxVisits: 5,
});

/** `first` and `second` are the ids of two AIs that are set up. */
export function largeDraft(first: string, second: string): GenerationPreview {
  const ai = (agentProfileId: string, prompt: string): NodeConfig => ({
    agentProfileId,
    prompt,
  });
  const steps: [string, NodeKind, string, NodeConfig][] = [
    ['start', 'start', 'Start', {}],
    ['read', 'command', 'Read the ticket', bash(READ)],
    [
      'plan',
      'agent',
      'Plan the work',
      {
        ...ai(
          first,
          'Read the ticket below and AGENTS.md. Write a plan and save it as plan.md. Do not change package.json or CHANGELOG.md.\n{{node.read.output}}',
        ),
        askQuestions: true,
      },
    ],
    [
      'check-plan',
      'agent',
      'Review the plan',
      ai(second, 'Read plan.md and say what is missing. Do not edit plan.md.'),
    ],
    [
      'better-plan',
      'agent',
      'Improve the plan',
      ai(first, 'Correct plan.md with this review: {{node.check-plan.output}}'),
    ],
    ['worktrees', 'command', 'Create the worktrees', bash(WORKTREES)],
    ['code', 'agent', 'Write the code', ai(first, 'Do what plan.md says. Do not push.')],
    ['tests', 'command', 'Run the tests', bash(TESTS)],
    [
      'review',
      'agent',
      'Review the code',
      ai(second, 'Review the change against plan.md. Leave .env.example alone.'),
    ],
    [
      'fix',
      'agent',
      'Fix the findings',
      ai(first, 'Fix these findings: {{node.review.output}}'),
    ],
    ['push', 'command', 'Push and open the pull requests', bash(PUSH)],
    ['wait', 'command', 'Wait for the review bot', { ...bash(WAIT), maxVisits: 5 }],
    [
      'left',
      'condition',
      'Comments left and rounds left?',
      says('node.wait.output', 'OPEN='),
    ],
    [
      'answer',
      'agent',
      'Fix the comments',
      { ...ai(first, 'Fix the open comments and commit.'), maxVisits: 5 },
    ],
    [
      'push-again',
      'command',
      'Push the fixes',
      {
        ...bash(
          'for d in ../*-"{{input.ticket}}"; do\n  git -C "$d" push || exit 1\ndone',
        ),
        maxVisits: 5,
      },
    ],
    ['people', 'command', 'Ask the reviewers', { ...bash(REVIEWERS), publishes: true }],
    [
      'move',
      'command',
      'Move the ticket to In review',
      { ...bash(MOVE), publishes: true },
    ],
    [
      'report',
      'agent',
      'Write the report',
      ai(second, 'Say what was done, in short sentences.'),
    ],
    ['end', 'end', 'End', {}],
  ];
  const ways: [string, string, string?][] = [
    ['start', 'read'],
    ['read', 'plan'],
    ['plan', 'check-plan'],
    ['check-plan', 'better-plan'],
    ['better-plan', 'worktrees'],
    ['worktrees', 'code'],
    ['code', 'tests'],
    ['tests', 'review'],
    ['review', 'fix'],
    ['fix', 'push'],
    ['push', 'wait'],
    ['wait', 'left'],
    ['left', 'answer', 'true'],
    ['answer', 'push-again'],
    ['push-again', 'wait'],
    ['left', 'people', 'false'],
    ['people', 'move'],
    ['move', 'report'],
    ['report', 'end'],
  ];
  const workflow = createEmptyWorkflow('Ticket to review');
  workflow.inputs = [{ name: 'ticket', required: true }];
  workflow.nodes = steps.map(([id, type, label, config], index): WorkflowNode => ({
    id,
    type,
    label,
    config,
    position: { x: 0, y: index * 120 },
  }));
  workflow.edges = ways.map(([source, target, label = 'success']) => ({
    id: `${source}-${target}`,
    source,
    target,
    label,
  }));
  return {
    workflow,
    generationId: 'gen-large',
    proposalName: 'ticket-to-review',
    explanation: '',
    blocking: [],
    setupNeeded: [],
    unavailable: [],
    issues: [],
    riskLabels: [],
    riskyNodes: [],
    repairs: [],
    unmappedRoles: [],
    dependencies: {
      plan: { requiresFiles: ['AGENTS.md'], createsFiles: ['plan.md'] },
      // Only this script says itself what it needs.
      tests: { requiresCommands: ['npm', 'docker'] },
    },
  };
}
