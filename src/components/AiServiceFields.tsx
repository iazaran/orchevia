// The part of an agent that says which AI service it uses, with a saved key or
// on this computer, and what the model may do (v1.2.0).
import { Fragment, useEffect, useId, useState } from 'react';
import {
  availableServices,
  aiService,
  connectionAddress,
  connectionHost,
  isElsewhere,
  newConnection,
  serviceName,
  staysHere,
  type AiConnection,
  type AiFileAccess,
  type AiModel,
  type AiService,
} from '../lib/ai-services';
import {
  effortChoices,
  ROLE_LABELS,
  ROLE_PURPOSES,
  serviceProfileName,
  uniqueProfileName,
  validateProfile,
  WELL_KNOWN_ROLES,
  type AgentProfile,
  type WellKnownRole,
} from '../lib/agents';
import { getBackend } from '../lib/backend';
import { errorMessage } from '../lib/errors';
import { shown } from '../lib/language';
import { useAppStore } from '../store';
import { AppTools, useKnownTools } from './AppTools';
import { DirPicker } from './DirPicker';
import { FormError, useSubmitValidation } from './FormValidation';
import { KeyPicker } from './KeyPicker';
import { Notice } from './Notice';
import { OutsideAgentFields } from './OutsideAgentFields';
import { SecondChoiceField } from './SecondChoiceField';
import { Segmented } from './Segmented';
import { useUnsaved } from './useUnsaved';
import { sameContent } from '../lib/workflow';

/** Orchevia asks for the text alone here, and an agent of another system could act. */
const NOT_OUTSIDE: ReadonlySet<WellKnownRole> = new Set([
  'generalPurpose',
  'workflowGenerator',
  'workflowAssistance',
]);

const FILES: readonly { value: AiFileAccess; label: string }[] = [
  { value: 'none', label: 'No files' },
  { value: 'read', label: 'Read' },
  { value: 'write', label: 'Read and change' },
];

const FILES_HINT: Record<AiFileAccess, string> = {
  none: 'The model gets only the text of its step.',
  read: 'The model can read the files in the folder of its step.',
  write: 'The model can read, add and change files in the folder of its step.',
};

interface Listed {
  key: string;
  models: AiModel[];
  error: string | null;
}

/** The models of a service, read once its address and key are there. */
function useModels(connection: AiConnection): {
  listed: Listed | null;
  loading: boolean;
  again: () => void;
} {
  const [listed, setListed] = useState<Listed | null>(null);
  const [round, setRound] = useState(0);
  const { service, address, key } = connection;
  const speaks = aiService(service)?.agent;
  const ready =
    (speaks === undefined || speaks === 'mistral') &&
    'address' in connectionAddress(connection) &&
    ((key ?? '') !== '' || aiService(service)?.local === true || service === 'other');
  const wanted = ready ? JSON.stringify([service, address, key, round]) : null;
  useEffect(() => {
    if (wanted === null) return undefined;
    let shown = true;
    // An address changes with every letter that is typed.
    const timer = window.setTimeout(() => {
      getBackend()
        .listAiModels({ service, address, key })
        .then(
          (models) => ({ models, error: null }),
          (error: unknown) => ({ models: [], error: errorMessage(error) }),
        )
        .then((found) => {
          if (shown) setListed({ key: wanted, ...found });
        })
        .catch(() => undefined);
    }, 400);
    return () => {
      shown = false;
      window.clearTimeout(timer);
    };
  }, [wanted, service, address, key]);
  const current = listed?.key === wanted ? listed : null;
  return {
    listed: current,
    loading: wanted !== null && current === null,
    again: () => setRound((n) => n + 1),
  };
}

function ServiceOptions({
  title,
  services,
}: {
  title: string;
  services: readonly AiService[];
}): React.JSX.Element {
  return (
    <optgroup label={title}>
      {services.map((service) => (
        <option key={service.id} value={service.id}>
          {service.agent === 'a2a' ? shown(service.name) : service.name}
        </option>
      ))}
    </optgroup>
  );
}

/** `called` is what an agent of another system calls itself. */
type ChangeAgent = (
  patch: Partial<AgentProfile> | ((now: AgentProfile) => Partial<AgentProfile>),
  called?: string | null,
) => void;

export function AiServiceFields({
  form,
  onChange,
}: {
  form: AgentProfile;
  onChange: ChangeAgent;
}): React.JSX.Element {
  const id = useId();
  const apps = useAppStore((s) => s.mcpServers);
  const connection = form.connection ?? { service: '' };
  const service = aiService(connection.service);
  const name = serviceName(connection.service);
  const { listed, loading, again } = useModels(connection);
  const files = connection.files ?? 'none';
  const chosen = connection.apps ?? [];
  const only = connection.appTools ?? {};
  const known = useKnownTools(chosen.length > 0);
  const efforts = effortChoices(form);
  const offered = [
    ...(service?.suggested ?? []).filter(
      (model) => listed === null || listed.models.some((one) => one.id === model),
    ),
    ...(listed?.models ?? []).map((one) => one.id),
  ];
  const quick = [...new Set(offered)].slice(0, 6);
  // An agent that was looked up can answer after another change.
  const set = (patch: Partial<AiConnection>, called?: string): void =>
    onChange(
      (now) => ({ connection: { ...(now.connection ?? connection), ...patch } }),
      called,
    );
  /** Without a list the model may use every tool of the app. */
  const setTools = (app: string, tools?: string[]): void => {
    const others = Object.entries(only).filter(([one]) => one !== app);
    const all = tools === undefined ? others : [...others, [app, tools] as const];
    set({ appTools: all.length === 0 ? undefined : Object.fromEntries(all) });
  };
  const unread =
    listed?.error == null ? null : (
      <Notice inline variant="warn">
        {listed.error}{' '}
        <button type="button" className="btn btn-ghost btn-inline" onClick={again}>
          Try again
        </button>
      </Notice>
    );

  return (
    <>
      <div className="field">
        <label className="field-label" htmlFor={`${id}-service`}>
          AI service
        </label>
        <select
          id={`${id}-service`}
          className="input"
          value={connection.service}
          onChange={(e) => {
            const next = aiService(e.target.value);
            if (next === undefined) return;
            // What the model may do is the person's choice, not the service's.
            onChange(
              {
                ...(next.agent === undefined ? {} : { role: undefined }),
                connection: {
                  ...newConnection(next),
                  ...(next.tools === false
                    ? {}
                    : {
                        files,
                        web: connection.web === true,
                        apps: chosen,
                        appTools: connection.appTools,
                      }),
                },
                model: undefined,
                effort: undefined,
              },
              null,
            );
          }}
        >
          {service === undefined && <option value="">Choose a service</option>}
          <ServiceOptions
            title="With your key"
            services={availableServices().filter(
              (s) => s.local !== true && s.address !== '' && s.agent === undefined,
            )}
          />
          <ServiceOptions
            title="On this computer, without a key"
            services={availableServices().filter((s) => s.local === true)}
          />
          <ServiceOptions
            title="Your own"
            services={availableServices().filter(
              (s) => s.address === '' && s.agent === undefined,
            )}
          />
          <ServiceOptions
            title="Agents of another system"
            services={availableServices().filter((s) => s.agent !== undefined)}
          />
        </select>
        {service !== undefined && service.page !== '' && (
          <span className="field-hint">
            {service.agent !== undefined
              ? 'It has its own rules, tools and costs. Orchevia sends it the text of the step and waits for its answer. '
              : service.local !== true
                ? 'You pay the service for what you use. '
                : staysHere(connection)
                  ? 'Your text stays on this computer. Start the program first. '
                  : 'Your text goes to the computer at the address below. Start the program there first. '}
            <button
              type="button"
              className="btn btn-ghost btn-inline"
              onClick={() => {
                void getBackend()
                  .openLink(service.page)
                  .catch((err: unknown) => {
                    useAppStore
                      .getState()
                      .pushUiNotice({ content: errorMessage(err), variant: 'error' });
                  });
              }}
            >
              {service.agent !== undefined
                ? 'Read about it'
                : service.local
                  ? `Get ${name}`
                  : `Get a key from ${name}`}
            </button>
          </span>
        )}
      </div>
      {service?.agent !== undefined ? (
        <OutsideAgentFields
          key={service.id}
          service={service}
          connection={connection}
          model={form.model}
          agents={{
            list: listed?.models ?? [],
            note: loading ? (
              <span className="field-hint" role="status">
                Reading the agents…
              </span>
            ) : (
              unread
            ),
          }}
          onChange={set}
          onModel={(agent) => {
            onChange({ model: agent?.id }, agent?.name ?? null);
          }}
        />
      ) : (
        <>
          {(service?.local === true || service?.address === '') && (
            <div className="field">
              <label className="field-label" htmlFor={`${id}-address`}>
                Address{service.local ? ' (optional)' : ''}
              </label>
              <input
                id={`${id}-address`}
                className="input"
                value={connection.address ?? ''}
                placeholder={service.address || 'https://ai.example.com/v1'}
                onChange={(e) =>
                  set({ address: e.target.value === '' ? undefined : e.target.value })
                }
              />
              <span className="field-hint">
                {service.local
                  ? 'Change it only when the program runs on another computer or port.'
                  : 'For every service that works like OpenAI. Its address often ends in /v1.'}
              </span>
            </div>
          )}
          {service !== undefined && service.local !== true && (
            <KeyPicker
              label={service.address === '' ? 'Key (if it needs one)' : 'Key'}
              value={connection.key ?? ''}
              host={connectionHost(connection)}
              suggestedName={service.id === 'other' ? 'my-ai' : service.id}
              empty={service.address === '' ? 'No key' : 'Choose a key'}
              onChange={(key) => set({ key: key === '' ? undefined : key })}
            />
          )}
          <div className="field">
            <label className="field-label" htmlFor={`${id}-model`}>
              Model
            </label>
            <input
              id={`${id}-model`}
              className="input"
              list={`${id}-models`}
              value={form.model ?? ''}
              placeholder={quick[0] ?? 'The name of the model'}
              onChange={(e) =>
                onChange({ model: e.target.value === '' ? undefined : e.target.value })
              }
            />
            <datalist id={`${id}-models`}>
              {(listed?.models ?? []).map((model) => (
                <option key={model.id} value={model.id}>
                  {model.name}
                </option>
              ))}
            </datalist>
            {quick.length > 0 && (
              <div className="chip-list" role="group" aria-label="Suggested models">
                {quick.map((model) => (
                  <button
                    key={model}
                    type="button"
                    className={`tool-chip${form.model === model ? ' selected' : ''}`}
                    aria-pressed={form.model === model}
                    onClick={() => onChange({ model })}
                  >
                    {model}
                  </button>
                ))}
              </div>
            )}
            <span className="field-hint" role="status">
              {loading
                ? 'Reading the models…'
                : listed !== null && listed.models.length > quick.length
                  ? `${name} offers ${String(listed.models.length)} models. Type to find one.`
                  : ''}
            </span>
            {unread}
          </div>
          {efforts.length > 0 && (
            <div className="field">
              <label className="field-label" htmlFor={`${id}-effort`}>
                How long it thinks
              </label>
              <select
                id={`${id}-effort`}
                className="input"
                value={form.effort ?? ''}
                onChange={(e) =>
                  onChange({ effort: e.target.value === '' ? undefined : e.target.value })
                }
              >
                <option value="">The model decides</option>
                {efforts.map((level) => (
                  <option key={level.value} value={level.value}>
                    {level.label}: {level.description}
                  </option>
                ))}
              </select>
              {form.effort !== undefined && (
                <span className="field-hint">
                  Not every model has this choice. If a step stops because of it, choose
                  “The model decides”.
                </span>
              )}
            </div>
          )}
          {service?.tools === false ? (
            <p className="field-hint">
              {name} looks things up on the web and answers. It cannot use files or apps.
            </p>
          ) : (
            <fieldset className="field ai-access">
              <legend className="field-label">What it may do</legend>
              <Segmented
                label="Files"
                value={files}
                options={FILES}
                onChange={(next) => set({ files: next })}
              />
              <span className="field-hint">
                {FILES_HINT[files]}
                {files !== 'none' && ' Files that hold keys, such as .env, stay private.'}
              </span>
              <label className="check-row">
                <input
                  type="checkbox"
                  checked={connection.web === true}
                  onChange={(e) => set({ web: e.target.checked })}
                />
                Read web pages
              </label>
              {apps
                .filter((app) => app.enabled || chosen.includes(app.id))
                .map((app) => (
                  <Fragment key={app.id}>
                    <label className="check-row">
                      <input
                        type="checkbox"
                        checked={chosen.includes(app.id)}
                        onChange={(e) =>
                          set({
                            apps: e.target.checked
                              ? [...chosen, app.id]
                              : chosen.filter((one) => one !== app.id),
                          })
                        }
                      />
                      Use {app.name}
                      {app.enabled ? '' : ' (turned off)'}
                    </label>
                    {app.enabled && chosen.includes(app.id) && (
                      <AppTools
                        app={app}
                        chosen={only[app.id]}
                        known={known}
                        onChange={(tools) => setTools(app.id, tools)}
                      />
                    )}
                  </Fragment>
                ))}
              {chosen
                .filter((one) => !apps.some((app) => app.id === one))
                .map((one) => (
                  <label className="check-row" key={one}>
                    <input
                      type="checkbox"
                      checked
                      onChange={() => set({ apps: chosen.filter((app) => app !== one) })}
                    />
                    An app that was removed
                  </label>
                ))}
              {(connection.web === true || chosen.length > 0) && (
                <span className="field-hint">
                  {chosen.length > 0
                    ? chosen.some((app) => only[app] !== undefined)
                      ? 'The model can use the tools that you allow here, without asking. '
                      : 'The model can do everything that a chosen app can do, without asking. '
                    : ''}
                  A web page or a message can try to mislead a model. Give it only what
                  its work needs.
                </span>
              )}
              {chosen.length > 0 && (
                <span className="field-hint">
                  This choice is for this AI. Programs such as Claude Code and Codex have
                  their own rules for tools.
                </span>
              )}
            </fieldset>
          )}
        </>
      )}
    </>
  );
}

/** Make or change an agent that uses an AI service. Goes into a `Modal`. */
export function AiServiceEditor({
  initial,
  saving,
  onCancel,
  onSave,
}: {
  initial: AgentProfile;
  saving: boolean;
  onCancel: () => void;
  onSave: (profile: AgentProfile) => void;
}): React.JSX.Element {
  const id = useId();
  const profiles = useAppStore((s) => s.profiles);
  const isNew = !profiles.some((p) => p.id === initial.id);
  const [{ form }, setDraft] = useState<{
    form: AgentProfile;
    named: boolean;
    called: string | null;
  }>({ form: initial, named: !isNew, called: null });
  useUnsaved(!sameContent(form, initial));
  const validation = useSubmitValidation(validateProfile(form));
  const change: ChangeAgent = (patch, called) =>
    setDraft((now) => {
      const next = {
        ...now.form,
        ...(typeof patch === 'function' ? patch(now.form) : patch),
      };
      const own = called === undefined ? now.called : called;
      const name =
        own === null
          ? serviceProfileName(next, profiles)
          : uniqueProfileName(own, profiles, next.id);
      return { ...now, called: own, form: now.named ? next : { ...next, name } };
    });
  const outside = isElsewhere(form.connection);
  const role = form.role ?? '';
  const known = (WELL_KNOWN_ROLES as readonly string[]).includes(role);
  const minutes = Math.round(form.defaultTimeoutSecs / 60);

  return (
    <>
      <h3 className="modal-title">{isNew ? 'Connect an AI' : 'Edit the AI agent'}</h3>
      <div className="modal-body" aria-busy={saving}>
        <AiServiceFields form={form} onChange={change} />
        <details className="step-more">
          <summary>Name, kind of work and more</summary>
          <div className="field">
            <label className="field-label" htmlFor={`${id}-name`}>
              Name
            </label>
            <input
              id={`${id}-name`}
              className="input"
              value={form.name}
              onChange={(e) => {
                const name = e.target.value;
                setDraft((now) => ({
                  ...now,
                  named: true,
                  form: { ...now.form, name },
                }));
              }}
            />
          </div>
          <div className="field">
            <label className="field-label" htmlFor={`${id}-role`}>
              Kind of work
            </label>
            <select
              id={`${id}-role`}
              className="input"
              value={role}
              onChange={(e) => change({ role: e.target.value || undefined })}
            >
              <option value="">Only where I choose it</option>
              {WELL_KNOWN_ROLES.filter((one) => !outside || !NOT_OUTSIDE.has(one)).map(
                (one) => (
                  <option key={one} value={one}>
                    {ROLE_LABELS[one]}
                  </option>
                ),
              )}
              {role !== '' && !known && <option value={role}>{role}</option>}
            </select>
            <span className="field-hint">
              {role === 'generalPurpose'
                ? 'It does every kind of work that no other agent is for.'
                : known
                  ? ROLE_PURPOSES[role as WellKnownRole]
                  : 'Workflows use it only in the steps that name it.'}
            </span>
          </div>
          <div className="field">
            <label className="field-label" htmlFor={`${id}-best`}>
              Best for (optional)
            </label>
            <input
              id={`${id}-best`}
              className="input"
              value={form.bestFor ?? ''}
              maxLength={160}
              placeholder="e.g. Friendly customer emails in French"
              onChange={(e) => change({ bestFor: e.target.value || undefined })}
            />
          </div>
          <SecondChoiceField
            id={`${id}-second`}
            profile={form}
            profiles={profiles}
            onChange={(secondChoice) => change({ secondChoice })}
          />
          <label className="check-row">
            <input
              type="checkbox"
              checked={form.workingDirMode === 'profile'}
              onChange={(e) =>
                change({ workingDirMode: e.target.checked ? 'profile' : 'node' })
              }
            />
            Always work in the same folder
          </label>
          {form.workingDirMode === 'profile' && (
            <DirPicker
              id={`${id}-folder`}
              label="Folder"
              value={form.workingDir ?? ''}
              onChange={(folder) =>
                change({ workingDir: folder === '' ? undefined : folder })
              }
            />
          )}
          <div className="field">
            <label className="field-label" htmlFor={`${id}-limit`}>
              Stop a step after (minutes)
            </label>
            <input
              id={`${id}-limit`}
              className="input"
              type="number"
              min={1}
              max={720}
              value={minutes}
              onChange={(e) =>
                change({ defaultTimeoutSecs: Math.round(Number(e.target.value)) * 60 })
              }
            />
          </div>
        </details>
      </div>
      <div className="modal-footer">
        <FormError error={validation.error} />
        <button
          type="button"
          className="btn btn-ghost"
          disabled={saving}
          onClick={onCancel}
        >
          Cancel
        </button>
        <button
          type="button"
          className="btn btn-primary"
          disabled={saving}
          onClick={() => validation.attempt(() => onSave(form))}
        >
          {saving ? 'Saving…' : 'Save'}
        </button>
      </div>
    </>
  );
}
