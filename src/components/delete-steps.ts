import { t } from '../lib/language';
import { deleteSteps, type Deletion } from '../lib/plan';
import { stepName } from '../lib/run-report';
import type { Workflow } from '../lib/workflow';
import { confirmDialog } from './ConfirmDialog';

/**
 * Deletes steps from the steps view and from the map, after a question when
 * more goes than the person chose: other steps, or a way back. `null` when the
 * person keeps them.
 */
export async function askToDelete(
  workflow: Workflow,
  ids: readonly string[],
  edges?: ReadonlySet<string>,
): Promise<Deletion | null> {
  const deletion = deleteSteps(workflow, ids, edges);
  const named = (id: string): string[] => {
    const node = workflow.nodes.find((one) => one.id === id);
    return node === undefined ? [] : [stepName(id, node)];
  };
  const others = [...deletion.gone].filter((id) => !ids.includes(id)).flatMap(named);
  const why = deletion.back
    .flatMap(named)
    .map((name) =>
      t('The way back to “{0}” goes too. The run does not go back from here any more.', [
        name,
      ]),
    );
  if (others.length > 0)
    why.push(
      others.length === 1
        ? t('One more step goes too, because nothing else leads to it.', [])
        : t('{0} more steps go too, because nothing else leads to them.', [
            String(others.length),
          ]),
    );
  if (why.length === 0) return deletion;
  const [only = ''] = ids.length === 1 ? ids.flatMap(named) : [];
  const yes = await confirmDialog({
    title:
      ids.length === 1
        ? t('Delete “{0}”?', [only])
        : t('Delete these {0} steps?', [String(ids.length)]),
    message: why.join(' '),
    names: others,
    confirmLabel: 'Delete',
    danger: true,
  });
  return yes ? deletion : null;
}
