/**
 * A step that is not finished: an import can hold work that Orchevia does not
 * do, or does only with a connection that nobody chose yet. Every kind of run
 * stops there. Mirrors `crates/core/src/unfinished.rs`.
 */
import type { NodeKind, WorkflowNode } from './workflow';

type Step = Pick<WorkflowNode, 'type' | 'config'>;

/** The longest text that says what is missing, in characters. */
export const MAX_UNFINISHED = 2_000;

/** How the message of a run ends when it came to such a step. */
export const NOT_FINISHED = 'is not finished, so the run stopped there.';

/** What is missing in this step. An empty text stops a run too. */
export const missingIn = (node: Step): string | undefined => node.config.unfinished;

/** Whether a step of this kind does something that a run could stop before. */
export const canBeUnfinished = (kind: NodeKind): boolean =>
  kind !== 'start' && kind !== 'end' && kind !== 'approval';

/** What is wrong with the text itself. */
export function unfinishedProblem(node: Step): string | null {
  const text = missingIn(node);
  if (text === undefined) return null;
  if (text.trim() === '') return 'Write what is missing in this step.';
  if (Array.from(text).length > MAX_UNFINISHED)
    return `What is missing in this step has at most ${String(MAX_UNFINISHED)} characters.`;
  // An older Orchevia does not know this setting, so it must not find a command
  // that it could run.
  return node.type === 'command' &&
    (node.config.executable ?? node.config.scriptFile) !== undefined
    ? 'A step that is not finished cannot have a command yet.'
    : null;
}

/** Why a run stopped at this step. */
export function stoppedText(node: Step): string {
  const text = (missingIn(node) ?? '').trim();
  const stopped = 'This step is not finished, so the run stopped here.';
  return text === '' ? stopped : `${stopped} ${text}`;
}

/** The command that an import read and that nobody allowed yet. */
export const waitingCommand = (node: Step): string[] | null =>
  node.type === 'command' &&
  missingIn(node) !== undefined &&
  (node.config.args ?? []).length > 0
    ? (node.config.args ?? [])
    : null;

/** The step as the person finished it. A command that waited is taken over. */
export function finished(node: WorkflowNode): WorkflowNode {
  const { unfinished: _missing, ...config } = node.config;
  const command = waitingCommand(node);
  if (command === null) return { ...node, config };
  const [executable = '', ...args] = command;
  return { ...node, config: { ...config, executable, args } };
}
