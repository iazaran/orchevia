import { useState } from 'react';
import { getBackend, mayEdit, mayRun } from '../lib/backend';
import { errorMessage } from '../lib/errors';
import { showStarted } from '../lib/go-on';
import { OLDER_COMPUTER } from '../lib/lookout';
import { isNestedRun } from '../lib/nested';
import type { StoredRun, StoredWorkflow } from '../lib/workflow';
import { useAppStore } from '../store';
import { useKeepExample } from './Examples';
import { MenuButton, type MenuItem } from './Menu';
import { pointAt } from './PageHelp';
import { useRememberRun } from './RememberRun';
import { StartRunDialog } from './RunControls';

/** The conversation that is none: nothing is ever sent to it. */
const EXAMPLE_CHAT = 'example';

/** What a run is started with once more. The kind of event goes along: it says
 * that somebody else wrote the texts, so they stay marked for the AI and out of
 * commands. Nobody gets an answer again only because a run is repeated. */
function onceMore(
  given: Record<string, string>,
  isChat: (id: string) => boolean,
): { inputs: Record<string, string>; origin: Record<string, string>; quiet: boolean } {
  const { watcherKind: kind, chatId = '' } = given;
  const quiet =
    chatId !== '' && chatId !== EXAMPLE_CHAT && (kind === 'NewMessage' || isChat(chatId));
  return {
    inputs: quiet ? { ...given, chatId: EXAMPLE_CHAT } : given,
    origin: kind === undefined ? {} : { watcherKind: kind },
    quiet,
  };
}

/** Start the saved workflow of a finished run once more, or change it. What the
 * person answered last time is filled in, and nothing starts before they say so. */
export function RunAgain({ run }: { run: StoredRun }): React.JSX.Element | null {
  const saved = useAppStore((s) => s.workflows.find((w) => w.id === run.workflowId));
  // The version that is on screen is the one that starts.
  const [asked, setAsked] = useState<StoredWorkflow | null>(null);
  const chats = useAppStore((s) => s.chats);
  const live = run.status === 'running' || run.status === 'paused';
  const { rehearsal, dryRun } = run.execution?.options ?? {};
  // A rehearsal has its own ways to start again.
  if (saved === undefined || live || isNestedRun(run) || rehearsal === true) return null;
  const again = onceMore(run.inputs ?? {}, (id) => chats.some((chat) => chat.id === id));
  const openWorkflow = (then: () => void): void => {
    const store = useAppStore.getState();
    store.selectWorkflow(saved.id);
    store.setView('workflows');
    // The page has to be there first.
    setTimeout(then);
  };
  return (
    <>
      {mayRun() && (
        <button type="button" className="btn" onClick={() => setAsked(saved)}>
          Run again
        </button>
      )}
      {mayEdit() && run.status === 'succeeded' && (
        <button
          type="button"
          className="btn btn-ghost"
          title="Say what should be different, and your AI suggests the change"
          onClick={() => openWorkflow(() => pointAt('workflow-refine'))}
        >
          Change how it works
        </button>
      )}
      {asked !== null && (
        <StartRunDialog
          workflow={asked.definition}
          initialMode={dryRun === true ? 'dry' : 'live'}
          initialInputs={again.inputs}
          note={
            again.quiet
              ? 'A message started this run. This time it works with an example conversation, so nobody gets the answer again. To write to the person, open the conversation.'
              : undefined
          }
          onClose={() => setAsked(null)}
          onShowNode={(nodeId) => {
            setAsked(null);
            openWorkflow(() => useAppStore.getState().selectNode(nodeId));
          }}
          onStart={async (inputs, options) => {
            const { runId } = await getBackend()
              .runWorkflow(
                asked.id,
                { ...inputs, ...again.origin },
                options,
                asked.updatedAt,
              )
              .catch((error: unknown) => {
                // An older computer does not take the kind of event. Without it
                // the texts would count as ones of the person who starts the run.
                throw errorMessage(error) === 'Unknown workflow input.'
                  ? new Error(OLDER_COMPUTER)
                  : error;
              });
            await showStarted(runId);
          }}
        />
      )}
    </>
  );
}

/** The chat whose message started this run, with everything before and after it. */
export function RunConversation({ run }: { run: StoredRun }): React.JSX.Element | null {
  const id = run.inputs?.chatId ?? '';
  const there = useAppStore((s) => s.chats.some((chat) => chat.id === id));
  if (!there) return null;
  return (
    <button
      type="button"
      className="btn btn-ghost"
      onClick={() => {
        const store = useAppStore.getState();
        store.setOpenChat(id);
        store.setView('conversations');
      }}
    >
      Open the conversation
    </button>
  );
}

/** What few people need for a finished run. */
export function RunMore({
  run,
  onMessage,
}: {
  run: StoredRun;
  onMessage: (text: string, variant?: 'info' | 'error') => void;
}): React.JSX.Element | null {
  const example = useKeepExample({ run, onMessage });
  const memory = useRememberRun({ run, onMessage });
  const items = [isNestedRun(run) ? null : example, memory.item].filter(
    (item): item is MenuItem => item !== null,
  );
  if (!mayEdit() || items.length === 0) return null;
  return (
    <>
      <MenuButton label="More for this run" items={items} />
      {memory.dialog}
    </>
  );
}
