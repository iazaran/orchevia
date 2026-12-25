import { PAGE_HELP } from '../lib/page-help';
import { useAppStore } from '../store';
import { Icon } from './Icon';

/** Beside the title of a page: the help that belongs to this page (v1.2.1). */
export function HelpMark(): React.JSX.Element {
  const view = useAppStore((s) => s.view);
  const setHelpOpen = useAppStore((s) => s.setHelpOpen);
  const label = `Help for ${PAGE_HELP[view].title}`;
  return (
    <button
      type="button"
      className="help-mark"
      aria-haspopup="dialog"
      aria-label={label}
      title={label}
      onClick={() => setHelpOpen(true)}
    >
      <Icon name="help" size={17} />
    </button>
  );
}
