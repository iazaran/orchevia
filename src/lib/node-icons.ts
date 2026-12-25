import type { NodeKind } from './workflow';

/** The sign of each kind of step, on the canvas and where a step is chosen. */
export const KIND_ICONS: Record<NodeKind, string> = {
  start: '●',
  command: '▸',
  approval: '⏸',
  agent: '✦',
  condition: '◆',
  git: '⑂',
  github: '⌾',
  ticket: '▤',
  mcp: '⬡',
  workflow: '⧉',
  http: '◍',
  data: '≡',
  wait: '◷',
  message: '✉',
  file: '▥',
  end: '■',
};
