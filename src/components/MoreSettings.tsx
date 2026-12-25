// Settings that most steps never need, behind one line (v1.2.0).
import { useState } from 'react';
import { useSimple } from '../lib/ui-mode';

/**
 * Stays open from one step to the next, for people who use it. Until somebody
 * opens or closes it, the advanced view shows it and the simple one does not.
 */
let chosen: { simple: boolean; open: boolean } | null = null;

export function MoreSettings({
  changed,
  children,
}: {
  /** What is set in here already, so that nobody has to open it to know. */
  changed: string[];
  children: React.ReactNode;
}): React.JSX.Element {
  const simple = useSimple();
  const [, redraw] = useState(0);
  const open = chosen?.simple === simple ? chosen.open : !simple;
  return (
    <details
      className="more-settings"
      open={open}
      onToggle={(e) => {
        if (e.currentTarget.open === open) return;
        chosen = { simple, open: e.currentTarget.open };
        redraw((count) => count + 1);
      }}
    >
      <summary>
        More settings
        {changed.length > 0 && (
          <span className="field-hint"> · set: {changed.join(', ')}</span>
        )}
      </summary>
      {children}
    </details>
  );
}
