import { useMemo } from 'react';
import { aiShare, type AiShare } from '../lib/asks-ai';
import { stepNames } from '../lib/run-report';
import type { Workflow } from '../lib/workflow';
import { useAppStore } from '../store';

/** Which steps of a draft ask an AI each time it runs (v1.3.0). Counted from the
 * steps, whatever the AI that wrote the draft says about them. How often that can
 * be in all stands in the estimate below it. */
export function DraftAiShare({ draft }: { draft: Workflow }): React.JSX.Element | null {
  const workflows = useAppStore((s) => s.workflows);
  const servers = useAppStore((s) => s.mcpServers);
  const share = useMemo(
    () => aiShare(draft, (id) => workflows.find((w) => w.id === id)?.definition, servers),
    [draft, workflows, servers],
  );
  const { total, lists, rounds, checked, open, outside, perhaps, unclear } = share;
  if (total === 0) return null;
  return (
    <div className="preview-ai-share">
      <p>
        <strong>{howMany(share)}</strong>
      </p>
      <p className="field-hint">
        {lists.length > 0 &&
          `For ${stepNames(lists)}, an AI is asked for each entry of the list. `}
        {rounds.length > 0 && `${stepNames(rounds)} can ask again in each round. `}
        {checked.length > 0 &&
          `For ${stepNames(checked)}, another AI also checks the answer. `}
        {open.length > 0 &&
          `What ${stepNames(open)} does depends on the workflow that you choose for it. `}
        {outside.length === 1 &&
          `${stepNames(outside)} uses no AI. It sends or fetches something outside this computer. `}
        {outside.length > 1 &&
          `${stepNames(outside)} use no AI. They send or fetch something outside this computer. `}
        {unclear.length > 0 &&
          `Orchevia cannot see whether an AI is asked in ${stepNames(unclear)}. `}
        {perhaps.length > 0 &&
          `Orchevia cannot see whether something leaves this computer in ${stepNames(perhaps)}.`}
      </p>
    </div>
  );
}

function howMany({ total, asking, always, open, unclear }: AiShare): string {
  const count = asking.length;
  if (unclear.length > 0)
    return count === 0
      ? 'Orchevia sees no step that asks an AI.'
      : count === 1
        ? `Orchevia sees 1 of ${String(total)} steps that asks an AI.`
        : `Orchevia sees ${String(count)} of ${String(total)} steps that ask an AI.`;
  if (count === 0)
    return open.length > 0
      ? 'No step asks an AI by itself.'
      : 'No AI is needed to run it. Its steps follow fixed rules.';
  if (count === total)
    return total === 1
      ? 'Its only step asks an AI each time it runs.'
      : 'Every step asks an AI each time a run comes to it.';
  if (count === 1)
    return always
      ? `1 of ${String(total)} steps asks an AI each time it runs. The others follow fixed rules.`
      : `At most 1 of ${String(total)} steps asks an AI each time it runs. The others follow fixed rules.`;
  return always
    ? `${String(count)} of ${String(total)} steps ask an AI each time it runs. The others follow fixed rules.`
    : `At most ${String(count)} of ${String(total)} steps ask an AI each time it runs. The others follow fixed rules.`;
}
