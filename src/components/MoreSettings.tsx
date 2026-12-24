// Settings that most steps never need, behind one line (v1.2.0).
import { useState } from 'react';

/** Stays open from one step to the next, for people who use it. */
let lastOpen = false;

export function MoreSettings({
  changed,
  children,
}: {
  /** What is set in here already, so that nobody has to open it to know. */
  changed: string[];
  children: React.ReactNode;
}): React.JSX.Element {
  const [open, setOpen] = useState(lastOpen);
  return (
    <details
      className="more-settings"
      open={open}
      onToggle={(e) => {
        lastOpen = e.currentTarget.open;
        setOpen(lastOpen);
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
