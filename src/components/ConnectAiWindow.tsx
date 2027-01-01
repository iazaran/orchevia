// Connect an AI, in a window over what needs one. Nothing below it is closed.
import { useState } from 'react';
import { CUSTOM_CLI_PRESETS, profileFromPreset, profilePreset } from '../lib/agents';
import { getBackend } from '../lib/backend';
import { errorMessage } from '../lib/errors';
import { AI_SUBSCRIPTIONS, profilesToCreate, type AiSubscription } from '../lib/personal';
import type { ToolStatus } from '../lib/workflow';
import { useAppStore } from '../store';
import { FormError } from './FormValidation';
import { Modal } from './Modal';
import { AiStep, subscriptionCli } from './OnboardingWizard';

const names = (subs: readonly AiSubscription[]): string =>
  subs.map((sub) => subscriptionCli(sub).name).join(', ');
const connected = (subs: readonly AiSubscription[]): string =>
  `${names(subs)} ${subs.length === 1 ? 'is' : 'are'} connected.`;

export function ConnectAiWindow({ onClose }: { onClose: () => void }): React.JSX.Element {
  const profiles = useAppStore((s) => s.profiles);
  const tools = useAppStore((s) => s.tools);
  const [picked, setPicked] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const found = (
    sub: AiSubscription,
    all: readonly ToolStatus[],
  ): ToolStatus | undefined =>
    all.find((tool) => tool.id === subscriptionCli(sub).toolId && tool.installed);
  const isConnected = (sub: AiSubscription): boolean =>
    profiles.some((one) =>
      sub.adapter === undefined
        ? one.adapter === 'custom' && profilePreset(one)?.id === sub.preset
        : one.adapter === sub.adapter,
    );
  // One is enough to begin, and best one that is signed in already.
  const ready = AI_SUBSCRIPTIONS.filter(
    (sub) => found(sub, tools) !== undefined && !isConnected(sub),
  );
  const first =
    ready.find((sub) => found(sub, tools)?.catalog?.signedIn === true) ?? ready[0];
  const chosen = picked ?? (first === undefined ? [] : [first.id]);

  const done = (content: string): void => {
    useAppStore.getState().pushUiNotice({ content });
    onClose();
  };
  const connect = async (): Promise<void> => {
    const store = useAppStore.getState();
    // It was perhaps installed a moment ago.
    await store.refreshTools();
    const now = useAppStore.getState().tools;
    const subs = AI_SUBSCRIPTIONS.filter((sub) => chosen.includes(sub.id));
    const here = subs.filter((sub) => found(sub, now) !== undefined);
    const missing = subs.filter((sub) => !here.includes(sub));
    const fresh = here.filter((sub) => !isConnected(sub));
    const made = profilesToCreate(
      profiles,
      fresh.flatMap(({ adapter }) => (adapter === undefined ? [] : [adapter])),
      ['generalPurpose'],
      CUSTOM_CLI_PRESETS.filter(({ id }) =>
        fresh.some(({ preset }) => preset === id),
      ).map((preset) => profileFromPreset(preset, now)),
      profiles,
      now,
    );
    for (const profile of made) await getBackend().saveAgentProfile(profile);
    if (made.length > 0) await store.refreshProfiles();
    if (missing.length === 0) {
      done(connected(here));
      return;
    }
    setPicked(missing.map(({ id }) => id));
    setError(
      `${here.length === 0 ? '' : `${connected(here)} `}${names(missing)} ${missing.length === 1 ? 'is' : 'are'} not on this computer yet. Follow the steps above, then choose Connect.`,
    );
  };

  return (
    <Modal
      label="Connect an AI"
      maxWidth={820}
      className="wizard"
      closeDisabled={busy}
      onClose={onClose}
    >
      <h2 className="modal-title">Connect an AI</h2>
      <div className="modal-body">
        <AiStep
          chosen={chosen}
          onChange={(next) => {
            setError(null);
            setPicked(next);
          }}
          alone={{
            isConnected,
            onConnected: (name) => done(`${name} is connected.`),
          }}
        />
      </div>
      <div className="modal-footer">
        <FormError error={error} />
        <button type="button" className="btn" disabled={busy} onClick={onClose}>
          Cancel
        </button>
        <button
          type="button"
          className="btn btn-primary"
          disabled={busy}
          onClick={() => {
            if (chosen.length === 0) {
              setError('Choose the AI that you have, or connect one with a key.');
              return;
            }
            setBusy(true);
            setError(null);
            connect()
              .catch((err: unknown) => setError(errorMessage(err)))
              .finally(() => setBusy(false));
          }}
        >
          {busy ? 'Connecting…' : 'Connect'}
        </button>
      </div>
    </Modal>
  );
}
