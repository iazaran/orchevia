import { useState } from 'react';

/**
 * A section that opens when something in it is set. It never closes by itself:
 * an emptied field would take away the section that a person types in.
 */
export function Fold({
  open,
  className,
  children,
}: {
  open: boolean;
  className: string;
  children: React.ReactNode;
}): React.JSX.Element {
  const [asked, setAsked] = useState(open);
  const [shown, setShown] = useState(open);
  if (open !== asked) {
    setAsked(open);
    if (open) setShown(true);
  }
  return (
    <details
      className={className}
      open={shown}
      onToggle={(e) => setShown(e.currentTarget.open)}
    >
      {children}
    </details>
  );
}
