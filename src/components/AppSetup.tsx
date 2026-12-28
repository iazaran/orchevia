// One app from the list of all apps: its ready actions without AI, its tools
// for an AI step, or both, and what is there already (v1.3.0).
import { useState } from 'react';
import { pairedBrowser } from '../lib/backend';
import {
  appDeeds,
  appFamily,
  isMicrosoftApp,
  lacksPermission,
  type AppConnection,
  type BusinessApp,
} from '../lib/business-apps';
import type { McpPreset, McpServerConfig } from '../lib/integrations';
import { shown } from '../lib/language';
import { AppConnect } from './AppConnect';
import { NotTestedYet } from './AppPicker';
import { BrandIcon } from './BrandIcon';
import { Notice } from './Notice';
import { useAppConnections } from './useAppConnections';

/** The ways to use one app. At least one of the two is there. */
export interface AppWays {
  app?: BusinessApp;
  preset?: McpPreset;
}

/** The tools that an AI step gets, and the setups of them that are saved. */
function AiTools({
  preset,
  saved,
  onAdd,
  onOpen,
}: {
  preset: McpPreset;
  saved: readonly McpServerConfig[];
  onAdd: () => void;
  onOpen: (server: McpServerConfig) => void;
}): React.JSX.Element {
  return (
    <>
      <h4 className="field-label">Tools for an AI step</h4>
      <p>With these tools, an AI step does what you describe to it.</p>
      <p className="field-hint">{preset.summary}</p>
      <div className="app-links">
        {saved.map((server) => (
          <button
            key={server.id}
            type="button"
            className="btn"
            onClick={() => onOpen(server)}
          >
            Open “{server.name}”
          </button>
        ))}
        <button type="button" className="btn" onClick={onAdd}>
          {saved.length === 0 ? 'Set it up for AI steps' : 'Set up another one'}
        </button>
      </div>
    </>
  );
}

export function AppSetup({
  ways: { app, preset },
  saved,
  onBack,
  onDone,
  onUse,
  onAdd,
  onOpen,
}: {
  ways: AppWays;
  /** The setups for AI steps that are there. */
  saved: readonly McpServerConfig[];
  onBack: () => void;
  onDone: () => void;
  /** Makes a workflow with one of the actions. Leave out where nobody can go there. */
  onUse?: (app: BusinessApp) => void;
  onAdd: (preset: McpPreset) => void;
  onOpen: (server: McpServerConfig) => void;
}): React.JSX.Element {
  const { connections } = useAppConnections();
  const [connecting, setConnecting] = useState(false);
  const [made, setMade] = useState<AppConnection | null>(null);
  const tools = preset !== undefined && (
    <AiTools preset={preset} saved={saved} onAdd={() => onAdd(preset)} onOpen={onOpen} />
  );
  const { id = '', name = '' } = app ?? preset ?? {};
  const title = (
    <h3 className="modal-title app-title">
      <BrandIcon kind="mcp" id={id} name={name} size={28} />
      {name}
    </h3>
  );
  if (app === undefined)
    return (
      <>
        {title}
        <div className="modal-body">
          {saved.length > 0 && (
            <Notice inline>It is set up. Your AI steps can use it.</Notice>
          )}
          {tools}
        </div>
        <div className="modal-footer">
          <button type="button" className="btn" onClick={onBack}>
            Back
          </button>
          <button type="button" className="btn btn-ghost" onClick={onDone}>
            Cancel
          </button>
        </div>
      </>
    );

  const own = (connections ?? []).filter((one) => one.app === appFamily(app));
  // An account of Microsoft that is there already is allowed one thing more.
  const account = isMicrosoftApp(app)
    ? own.find((one) => lacksPermission(app, one).length > 0)
    : undefined;
  const ready = made ?? own.find((one) => lacksPermission(app, one).length === 0);
  return (
    <>
      {title}
      <div className="modal-body">
        <p>{app.about}</p>
        {ready !== undefined && (
          <Notice inline>
            “{ready.name}” is connected. Open a workflow, choose “Add a step” and type
            what it should do, such as “{shown(appDeeds(app)[0]?.name ?? app.name)}”. You
            find the connection in Settings under Apps.
          </Notice>
        )}
        <h4 className="field-label">
          {tools === false ? 'What a step can do there' : 'Ready actions, without AI'}
        </h4>
        <NotTestedYet app={app} />
        <ul className="app-gives">
          {appDeeds(app).map((deed) => (
            <li key={deed.id}>
              <strong>{deed.name}.</strong> <span>{deed.help}</span>
            </li>
          ))}
        </ul>
        {tools}
      </div>
      <div className="modal-footer">
        <button type="button" className="btn" onClick={onBack}>
          Back
        </button>
        <button type="button" className="btn btn-ghost" onClick={onDone}>
          {made === null ? 'Cancel' : 'Done'}
        </button>
        {!pairedBrowser() && (
          <button
            type="button"
            className={ready === undefined ? 'btn btn-primary' : 'btn'}
            disabled={connections === null}
            onClick={() => setConnecting(true)}
          >
            {ready === undefined ? `Connect ${app.name}` : 'Connect another one'}
          </button>
        )}
        {ready !== undefined && onUse !== undefined && (
          <button type="button" className="btn btn-primary" onClick={() => onUse(app)}>
            Use it in a new workflow
          </button>
        )}
      </div>
      {connecting && (
        <AppConnect
          app={app}
          connections={own}
          {...(account !== undefined && { existing: account })}
          onClose={() => setConnecting(false)}
          onConnected={(connection) => {
            setConnecting(false);
            setMade(connection);
          }}
        />
      )}
    </>
  );
}
