import { t } from '../lib/language';
import { deleteSteps, type Deletion } from '../lib/plan';
import { stepName } from '../lib/run-report';
import { sparedAnchors, type Workflow } from '../lib/workflow';
import { confirmDialog } from './ConfirmDialog';

/**
 * Deletes steps from the steps view and from the map, after a question when
 * more goes than the person chose: other steps, or a way back. `null` when the
 * person keeps them, or when they are gone already.
 *
 * Another device can change the workflow while the question is open. So the
 * answer counts for the workflow of that moment, which `now` reads, and when
 * more would go than the question named, it is asked again.
 */
export async function askToDelete(
  now: () => Workflow,
  chosen: readonly string[],
  edges?: ReadonlySet<string>,
): Promise<Deletion | null> {
  const { id: open } = now();
  let agreed: { gone: ReadonlySet<string>; back: readonly string[] } | null = null;
  for (;;) {
    const workflow = now();
    if (workflow.id !== open) return null;
    const spared = sparedAnchors(workflow, new Set(chosen));
    const ids = chosen.filter(
      (id) => !spared.has(id) && workflow.nodes.some((node) => node.id === id),
    );
    if (ids.length === 0) return null;
    const deletion = deleteSteps(workflow, ids, edges);
    const { gone, back } = deletion;
    const others = [...gone].filter((id) => !ids.includes(id));
    if (
      others.every((id) => agreed?.gone.has(id)) &&
      back.every((id) => agreed?.back.includes(id))
    )
      return deletion;
    const named = (id: string): string[] => {
      const node = workflow.nodes.find((one) => one.id === id);
      return node === undefined ? [] : [stepName(id, node)];
    };
    const why = back
      .flatMap(named)
      .map((name) =>
        t(
          'The way back to “{0}” goes too. The run does not go back from here any more.',
          [name],
        ),
      );
    if (others.length > 0)
      why.push(
        others.length === 1
          ? t('One more step goes too, because nothing else leads to it.', [])
          : t('{0} more steps go too, because nothing else leads to them.', [
              String(others.length),
            ]),
      );
    if (agreed !== null)
      why.unshift(t('The workflow has changed since you were asked.', []));
    const [only = ''] = ids.length === 1 ? ids.flatMap(named) : [];
    const yes = await confirmDialog({
      title:
        ids.length === 1
          ? t('Delete “{0}”?', [only])
          : t('Delete these {0} steps?', [String(ids.length)]),
      message: why.join(' '),
      names: others.flatMap(named),
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!yes) return null;
    agreed = deletion;
  }
}
