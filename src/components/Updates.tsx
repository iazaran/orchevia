import { useEffect, useState } from 'react';
import { getBackend, mayEdit, pairedBrowser } from '../lib/backend';
import { errorMessage } from '../lib/errors';
import { formatTime } from '../lib/time';
import {
  RECOVERY_URL,
  RELEASES_URL,
  UPDATE_CHECK_INTERVAL_MS,
  UPDATE_CHECK_SETTING,
  UPDATE_DISMISSED_SETTING,
  UPDATE_FIRST_CHECK_DELAY_MS,
  assetFor,
  canInstallInPlace,
  installSteps,
  lacksInstaller,
  type DesktopInfo,
} from '../lib/updates';
import { useAppStore } from '../store';
import { confirmDialog } from './ConfirmDialog';
import { Notice, useNoticeMessage } from './Notice';
import { Switch } from './Switch';

/** Automatic update checks: shortly after launch, then twice a day, unless off. */
export function useAutomaticUpdateChecks(): void {
  useEffect(() => {
    if (pairedBrowser()) return;
    let alive = true;
    const run = async (): Promise<void> => {
      try {
        const setting = await getBackend().getSetting(UPDATE_CHECK_SETTING);
        if (!alive || setting === '0') return;
      } catch {
        return;
      }
      await useAppStore.getState().checkForUpdates(true);
    };
    const first = setTimeout(() => {
      void run();
    }, UPDATE_FIRST_CHECK_DELAY_MS);
    const repeat = setInterval(() => {
      void run();
    }, UPDATE_CHECK_INTERVAL_MS);
    return () => {
      alive = false;
      clearTimeout(first);
      clearInterval(repeat);
    };
  }, []);
}

/** `undefined` until the desktop answers, `null` when it cannot. */
export function useDesktopInfo(): DesktopInfo | null | undefined {
  const [desktop, setDesktop] = useState<DesktopInfo | null>();
  useEffect(() => {
    let alive = true;
    void getBackend()
      .desktopInfo()
      .then((info) => {
        if (alive) setDesktop(info);
      })
      .catch(() => {
        if (alive) setDesktop(null);
      });
    return () => {
      alive = false;
    };
  }, []);
  return desktop;
}

/** App-wide banner while a newer release is available and not hidden. */
export function UpdateBanner(): React.JSX.Element | null {
  const check = useAppStore((s) => s.updateCheck);
  const setView = useAppStore((s) => s.setView);
  const desktop = useDesktopInfo();
  // undefined: still loading the hidden version, so nothing flashes.
  const [hidden, setHidden] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    let alive = true;
    void getBackend()
      .getSetting(UPDATE_DISMISSED_SETTING)
      .then((value) => {
        if (alive) setHidden(value);
      })
      .catch(() => {
        if (alive) setHidden(null);
      });
    return () => {
      alive = false;
    };
  }, []);
  if (check === null || !check.updateAvailable || hidden === undefined) return null;
  if (desktop === undefined || lacksInstaller(check.latest, desktop)) return null;
  const latest = check.latest.version;
  if (hidden === latest) return null;
  return (
    <Notice
      inline
      variant="info"
      className="update-banner"
      dismissLabel="Hide this update notice"
      onDismiss={() => {
        setHidden(latest);
        void getBackend()
          .setSetting(UPDATE_DISMISSED_SETTING, latest)
          .catch(() => {});
      }}
    >
      <span>
        <strong>Orchevia {latest} is ready.</strong> You have {check.current}; your
        workflows and history are kept when you update.
      </span>{' '}
      <button
        className="btn btn-ghost"
        onClick={() => {
          useAppStore.getState().setPendingSettingsSection('settings-updates');
          setView('settings');
        }}
      >
        How to update
      </button>
    </Notice>
  );
}

/** Settings → General → Updates: version, automatic checks, download and steps. */
export function UpdatesSection(): React.JSX.Element {
  const check = useAppStore((s) => s.updateCheck);
  const checking = useAppStore((s) => s.updateChecking);
  const error = useAppStore((s) => s.updateError);
  const checkForUpdates = useAppStore((s) => s.checkForUpdates);
  const desktop = useDesktopInfo() ?? null;
  const [auto, setAuto] = useState<boolean | null>(null);
  const [message, setMessage, messageVariant, messageEvent] = useNoticeMessage();
  useEffect(() => {
    let alive = true;
    void getBackend()
      .getSetting(UPDATE_CHECK_SETTING)
      .then((value) => {
        if (alive) setAuto(value !== '0');
      })
      .catch(() => {
        if (alive) setAuto(true);
      });
    return () => {
      alive = false;
    };
  }, []);
  const setAutomatic = (on: boolean): void => {
    setAuto(on);
    void getBackend()
      .setSetting(UPDATE_CHECK_SETTING, on ? '1' : '0')
      .catch((err: unknown) => {
        setAuto(!on);
        setMessage(errorMessage(err), 'error');
      });
  };
  const open = (url: string): void => {
    void getBackend()
      .openExternalUrl(url)
      .catch((err: unknown) => {
        setMessage(errorMessage(err), 'error');
      });
  };
  const [installing, setInstalling] = useState(false);
  const available = check?.updateAvailable === true ? check.latest : null;
  const asset = available === null ? undefined : assetFor(available, desktop);
  const lacking = available !== null && lacksInstaller(available, desktop);
  // A release built without the signing key has no manifest to install from.
  const inPlace =
    available !== null && !pairedBrowser() && canInstallInPlace(available, desktop);
  const install = async (target: string): Promise<void> => {
    const ok = await confirmDialog({
      title: `Install Orchevia ${target}?`,
      message:
        'Orchevia downloads the update, checks its signature, replaces this copy and restarts. Workflows, history and settings are kept, and runs that wait for you still wait afterwards. Running workflows must finish first.',
      confirmLabel: 'Install and restart',
    });
    if (!ok) return;
    setInstalling(true);
    setMessage(null);
    try {
      // Resolves only when the install fails: on success the app restarts.
      await getBackend().installUpdate(target);
    } catch (err: unknown) {
      setMessage(errorMessage(err), 'error');
    } finally {
      setInstalling(false);
    }
  };
  return (
    <section aria-labelledby="updates-title" className="tool-card settings-updates-card">
      {message !== null && (
        <Notice
          variant={messageVariant}
          eventId={messageEvent}
          onDismiss={() => {
            setMessage(null);
          }}
        >
          {message}
        </Notice>
      )}
      <div className="background-card-head">
        <h2 id="updates-title" className="card-title">
          Updates
        </h2>
        <Switch
          checked={auto === true}
          onChange={setAutomatic}
          label="Check for updates automatically"
          onText="Automatic checks on"
          offText="Automatic checks off"
          disabled={auto === null || !mayEdit()}
        />
      </div>
      <p className="field-hint" style={{ margin: '8px 0 0' }}>
        Orchevia asks GitHub for its latest release shortly after it starts and twice a
        day. The request carries nothing about you or your work, and nothing installs
        without you.
      </p>
      {installing && (
        <p className="field-hint" role="status" style={{ margin: '8px 0 0' }}>
          Downloading and installing… Orchevia restarts when it is done.
        </p>
      )}
      <p className="field-hint" role="status" style={{ margin: '8px 0 0' }}>
        {checking
          ? 'Checking…'
          : error !== null
            ? `Could not check: ${error}`
            : check === null
              ? 'Not checked yet.'
              : available !== null
                ? `Orchevia ${available.version} is ${lacking ? 'published' : 'available'} (checked ${formatTime(check.checkedAt)}).`
                : `You have the latest version (checked ${formatTime(check.checkedAt)}).`}
      </p>
      {available !== null && (
        <p className="field-hint" style={{ margin: '8px 0 0' }}>
          {lacking
            ? 'This release has no installer for Windows yet. Your copy keeps working. Check again later.'
            : installSteps(
                desktop === null ? null : { ...desktop, inPlaceUpdates: inPlace },
                asset?.name,
              )}
        </p>
      )}
      <div className="background-card-actions">
        <button
          className="btn"
          disabled={checking || !mayEdit()}
          onClick={() => {
            void checkForUpdates(true);
          }}
        >
          Check now
        </button>
        {inPlace && (
          <button
            className="btn btn-primary"
            disabled={installing}
            onClick={() => {
              void install(available.version);
            }}
          >
            {installing ? 'Installing…' : 'Install and restart'}
          </button>
        )}
        {asset !== undefined && (
          <button
            className={inPlace ? 'btn' : 'btn btn-primary'}
            onClick={() => {
              open(asset.url);
            }}
          >
            Download {asset.name}
          </button>
        )}
        <button
          className="btn btn-ghost"
          onClick={() => {
            open(available === null || lacking ? RELEASES_URL : available.url);
          }}
        >
          {available === null || lacking ? 'All releases' : "What's new"}
        </button>
        <button
          className="btn btn-ghost"
          onClick={() => {
            open(RECOVERY_URL);
          }}
        >
          Update and recovery help
        </button>
      </div>
    </section>
  );
}
