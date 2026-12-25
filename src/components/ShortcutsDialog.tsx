import { shown } from '../lib/language';
import { shortcutRows } from '../lib/shortcuts';
import { Modal } from './Modal';

/** The keyboard shortcuts sheet: ?, the Search palette or Settings → General. */
export function ShortcutsDialog({ onClose }: { onClose: () => void }): React.JSX.Element {
  const mac = /mac/i.test(navigator.platform);
  return (
    <Modal
      label="Keyboard shortcuts"
      onClose={onClose}
      closeLabel="Close keyboard shortcuts"
      onBackdrop={onClose}
      maxWidth={560}
      className="shortcuts-dialog"
    >
      <h2 className="modal-title">Keyboard shortcuts</h2>
      <div className="modal-body">
        {shortcutRows(mac).map((group) => (
          <section key={group.title} aria-label={group.title}>
            <h3 className="subsection-title">{group.title}</h3>
            <dl className="shortcut-list">
              {group.rows.map((row) => (
                <div key={`${row.keys.join('+')} ${row.label}`} className="shortcut-row">
                  <dt>{row.label}</dt>
                  <dd>
                    {row.keys.map((key, index) => (
                      <span key={key}>
                        {index > 0 && <span className="shortcut-plus">+</span>}
                        <kbd>{shown(key)}</kbd>
                      </span>
                    ))}
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
    </Modal>
  );
}
