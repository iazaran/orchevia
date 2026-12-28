// The list of business apps, from Home and from Search. Choosing an action
// makes a workflow with it and opens that (v1.3.0).
import { startWithAction } from '../lib/app-start';
import { businessApp } from '../lib/business-apps';
import { useAppStore } from '../store';
import { AppPicker } from './AppPicker';
import { useAppConnections } from './useAppConnections';

/** `app` is the id of the one to start with. Empty: all of them. */
export function AppsWindow({ app }: { app: string }): React.JSX.Element {
  const { connections } = useAppConnections();
  const setAppsOpen = useAppStore((s) => s.setAppsOpen);
  const setView = useAppStore((s) => s.setView);
  const known = businessApp(app);
  const toSettings = (query: string | null): void => {
    setAppsOpen(null);
    useAppStore.getState().setPendingAppSearch(query);
    setView('apps');
  };
  return (
    <AppPicker
      connections={connections ?? []}
      {...(known !== undefined && { startWith: known })}
      onClose={() => setAppsOpen(null)}
      onPick={(choice) => {
        setAppsOpen(null);
        void startWithAction(choice);
      }}
      intro={
        <p className="field-hint">
          Choose an action. Orchevia opens a new workflow with it, and nothing runs yet.
        </p>
      }
      onSearch={toSettings}
      footer={
        <button type="button" className="btn" onClick={() => toSettings(null)}>
          Connections and apps for AI
        </button>
      }
    />
  );
}
