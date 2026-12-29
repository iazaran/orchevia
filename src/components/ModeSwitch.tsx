import { getBackend } from '../lib/backend';
import { setUiMode, useUiMode, type UiMode } from '../lib/ui-mode';
import { useAppStore } from '../store';
import { Segmented } from './Segmented';

const GUIDE =
  'https://github.com/iazaran/orchevia/blob/main/docs/getting-started.md#simple-and-advanced';

/** What changed on the pages, said once after a switch (v1.2.1). */
function Changed({ to }: { to: UiMode }): React.JSX.Element {
  return (
    <span>
      {to === 'simple' ? (
        <>
          <strong>Simple is on.</strong> Everything is still there: under{' '}
          <strong>More</strong> in Settings, <strong>Show all</strong> in a menu and{' '}
          <strong>More settings</strong> in a step. Your workflows do the same as before.
        </>
      ) : (
        <>
          <strong>Advanced is on.</strong> Menus, steps and Settings show everything at
          once, and Home shows the numbers of your work. Your workflows do the same as
          before.
        </>
      )}{' '}
      <button
        type="button"
        className="btn btn-ghost btn-inline"
        onClick={() => {
          void getBackend()
            .openExternalUrl(GUIDE)
            .catch(() => undefined);
        }}
      >
        See all differences
      </button>
    </span>
  );
}

/** Simple or advanced: how much is shown at once, never what a workflow does. */
export function ModeSwitch({
  size,
  setup = false,
}: {
  size?: 'small';
  setup?: boolean;
}): React.JSX.Element {
  const mode = useUiMode();
  const change = (next: UiMode): void => {
    setUiMode(next);
    if (setup) {
      const store = useAppStore.getState();
      for (const notice of store.uiNotices)
        if (notice.group === 'ui-mode') store.removeUiNotice(notice.id);
      return;
    }
    useAppStore.getState().pushUiNotice({
      content: <Changed to={next} />,
      text: next === 'simple' ? 'Simple is on.' : 'Advanced is on.',
      group: 'ui-mode',
      waits: true,
      variant: 'info',
      offers: true,
    });
  };
  return (
    <Segmented<UiMode>
      label="How much to show"
      className="segmented-fill"
      {...(size !== undefined && { size })}
      value={mode}
      onChange={change}
      options={[
        {
          value: 'simple',
          label: 'Simple',
          title: 'Shows what most people need. Everything else is one click away.',
        },
        {
          value: 'advanced',
          label: 'Advanced',
          title: 'Shows every setting at once.',
        },
      ]}
    />
  );
}

/** Keep the same choice on the first screen and when reopening setup. */
export function ChooseView(): React.JSX.Element {
  return (
    <div className="wizard-view">
      <div className="row">
        <strong>Choose your view</strong>
        <ModeSwitch setup />
      </div>
      <p>
        Simple shows everyday tasks and a step-by-step plan. Advanced shows all tools and
        settings.
      </p>
      <p className="field-hint">
        Switch any time in the sidebar or under More on a phone. Your workflows stay the
        same.
      </p>
    </div>
  );
}
