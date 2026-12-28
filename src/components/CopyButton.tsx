import { useEffect, useRef, useState } from 'react';

/** Whether the last press copied something. `null`: nothing to say about it. */
type Copied = 'yes' | 'no' | null;

/**
 * Copies a text to the clipboard and says so for two seconds, also to a screen
 * reader. When the copy failed (no permission, no secure page), the button says
 * that until the next press.
 */
export function CopyButton({
  text,
  label = 'Copy',
  className = 'btn',
  disabled,
  onCopied,
}: {
  /** The text, or what makes it. `null`: there is nothing to copy now, and
   * whoever made it says why. */
  text: string | (() => Promise<string | null>);
  label?: string;
  className?: string;
  disabled?: boolean;
  onCopied?: () => void;
}): React.JSX.Element {
  const [copied, setCopied] = useState<Copied>(null);
  // Counts the presses, so that a second one starts its own two seconds.
  const [press, setPress] = useState(0);
  const latest = useRef(0);
  useEffect(() => {
    if (copied !== 'yes') return;
    const timer = setTimeout(() => {
      setCopied(null);
    }, 2000);
    return () => {
      clearTimeout(timer);
    };
  }, [copied, press]);

  const copy = async (): Promise<Copied> => {
    try {
      const ready = typeof text === 'string' ? text : await text();
      if (ready === null) return null;
      await navigator.clipboard.writeText(ready);
      return 'yes';
    } catch {
      return 'no';
    }
  };
  return (
    <>
      <button
        type="button"
        className={className}
        disabled={disabled}
        onClick={() => {
          const mine = ++latest.current;
          setCopied(null);
          void copy().then((next) => {
            if (mine !== latest.current) return;
            setPress(mine);
            setCopied(next);
            if (next === 'yes') onCopied?.();
          });
        }}
      >
        {copied === 'yes'
          ? 'Copied ✓'
          : copied === 'no'
            ? 'Not copied. Try again'
            : label}
      </button>
      <span className="sr-only" aria-live="polite">
        {copied === 'yes' ? 'Copied' : copied === 'no' ? 'Not copied. Try again' : ''}
      </span>
    </>
  );
}
