import { mayEdit, mayRun, pairedBrowser } from '../lib/backend';
import { guideUrl, PAGE_HELP, type HelpAction } from '../lib/page-help';
import { useAppStore } from '../store';
import { Icon } from './Icon';
import { openClickedLink } from './Markdown';
import { Modal } from './Modal';
import { WORK_STEP } from './OnboardingWizard';
import './PageHelp.css';

const store = useAppStore.getState;

function follow(action: HelpAction): void {
  if (action === 'draft') {
    store().setPendingIntent({ kind: 'generate', goal: '' });
    store().setView('workflows');
  } else if (action === 'teach') store().setTeachOpen(true);
  else if (action === 'folder') store().setLookout({ kind: 'folder' });
  else if (action === 'advisor') store().setView('advisor');
  else if (action === 'connectAi') store().setConnectAiOpen(true);
  else store().setWizardOpen(true, WORK_STEP);
}

/** A page can have a part twice, once for a phone, of which one is not drawn. */
function isDrawn(place: HTMLElement): boolean {
  for (let at: HTMLElement | null = place; at !== null; at = at.parentElement)
    if (at.hidden || getComputedStyle(at).display === 'none') return false;
  return true;
}

const placeOf = (point: string): HTMLElement | null =>
  [
    ...document.querySelectorAll<HTMLElement>(`[data-help~="${point}"], [id="${point}"]`),
  ].find(isDrawn) ?? null;

/** Brings a part of the page into view and marks it for a moment. */
export function pointAt(point: string): void {
  const place = placeOf(point);
  if (place === null) return;
  // A part that is folded shows nothing until it opens.
  for (let at = place.closest('details'); at !== null;) {
    at.open = true;
    at = at.parentElement?.closest('details') ?? null;
  }
  place.scrollIntoView({ block: 'center', inline: 'nearest' });
  place.classList.add('help-pointed');
  const target = place.matches('button, input, textarea, [tabindex]')
    ? place
    : place.querySelector<HTMLElement>('textarea, input, button:not(:disabled)');
  target?.focus({ preventScroll: true });
  setTimeout(() => place.classList.remove('help-pointed'), 4000);
}

/** What the open page is for, and how people get things done on it. */
export function PageHelp(): React.JSX.Element {
  const view = useAppStore((s) => s.view);
  const setHelpOpen = useAppStore((s) => s.setHelpOpen);
  const help = PAGE_HELP[view];
  const inBrowser = mayRun() ? help.inBrowser : (help.onlyLooking ?? help.inBrowser);
  const ways = help.ways.filter(({ acts }) => acts !== true || mayRun());
  const close = (): void => setHelpOpen(false);
  // The window gives the focus back when it closes: whatever comes after waits.
  const then = (next: () => void): void => {
    close();
    setTimeout(next);
  };
  return (
    <Modal
      label={`Help: ${help.title}`}
      className="page-help"
      maxWidth={640}
      onClose={close}
      onBackdrop={close}
    >
      <h2 className="modal-title">{help.title}</h2>
      <div className="modal-body">
        <p className="page-help-what">{help.what}</p>
        {inBrowser !== undefined && pairedBrowser() !== null && (
          <p className="page-help-note page-help-place">
            <Icon name="home" size={16} />
            <span>{inBrowser}</span>
          </p>
        )}
        <ul className="page-help-ways">
          {ways.map(({ want, how, point, go }) => (
            <li key={want}>
              <h3>{want}</h3>
              <p>{how}</p>
              {point !== undefined && placeOf(point) !== null && (
                <button
                  type="button"
                  className="btn"
                  aria-label={`Show me: ${want}`}
                  onClick={() => then(() => pointAt(point))}
                >
                  Show me
                </button>
              )}
              {go !== undefined && mayEdit() && (
                <button
                  type="button"
                  className="btn"
                  onClick={() => then(() => follow(go.action))}
                >
                  {go.label}
                </button>
              )}
            </li>
          ))}
        </ul>
        {help.note !== undefined && (
          <p className="page-help-note">
            <Icon name="sparkle" size={16} />
            <span>{help.note}</span>
          </p>
        )}
        <h3 className="page-help-more">More help</h3>
        <div className="page-help-links">
          {mayEdit() && (
            <button
              type="button"
              className="btn"
              onClick={() => then(() => store().setFirstResultOpen(true))}
            >
              Try a real task
            </button>
          )}
          <button
            type="button"
            className="btn"
            onClick={() => then(() => store().setDemo('reply'))}
          >
            Watch it catch a mistake
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => then(() => store().setShortcutsOpen(true))}
          >
            Keyboard shortcuts
          </button>
          <a
            className="btn"
            href={guideUrl(help.guide)}
            target="_blank"
            rel="noreferrer"
            onClick={openClickedLink}
          >
            Read the guide
          </a>
        </div>
      </div>
    </Modal>
  );
}
