import {
  Children,
  isValidElement,
  useContext,
  useEffect,
  useCallback,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type AnimationEvent,
} from 'react';
import { createPortal } from 'react-dom';
import { shown } from '../lib/language';
import { OLDER_COMPUTER } from '../lib/lookout';
import { InWindow, useHidden, useTopWindow } from '../lib/windows';
import { useAppStore, type UiNotice } from '../store';
import { CloseButton } from './CloseButton';

interface NoticeProps {
  variant?: 'info' | 'warn' | 'error';
  /** A new action may produce the same text as an earlier message. */
  eventId?: number;
  onDismiss?: () => void;
  dismissLabel?: string;
  role?: 'status' | 'alert' | 'form';
  style?: CSSProperties;
  className?: string;
  /** Contextual content (previews and saved run details), rather than an alert. */
  inline?: boolean;
  onAnimationEnd?: (event: AnimationEvent<HTMLDivElement>) => void;
  children: ReactNode;
}

function contentText(children: ReactNode): string {
  return Children.toArray(children)
    .map((child) =>
      isValidElement<{ children?: ReactNode }>(child)
        ? contentText(child.props.children)
        : typeof child === 'string' ||
            typeof child === 'number' ||
            typeof child === 'bigint'
          ? String(child)
          : '',
    )
    .join('');
}

/** Keep explicit severity alongside views that also need their latest message. */
export function useNoticeMessage(
  defaultVariant: 'info' | 'warn' | 'error' = 'info',
): [
  string | null,
  (text: string | null, variant?: 'info' | 'warn' | 'error') => void,
  'info' | 'warn' | 'error',
  number,
] {
  const [message, setMessage] = useState<{
    text: string | null;
    variant: 'info' | 'warn' | 'error';
    eventId: number;
  }>({ text: null, variant: defaultVariant, eventId: 0 });
  const update = useCallback(
    (text: string | null, variant: 'info' | 'warn' | 'error' = defaultVariant): void =>
      setMessage((previous) => ({ text, variant, eventId: previous.eventId + 1 })),
    [defaultVariant],
  );
  return [message.text, update, message.variant, message.eventId];
}

/** Shared feedback: queued outside the layout; inline only for contextual content
 * and in a window, where it stays with what it is about. */
export function Notice(given: NoticeProps): React.JSX.Element | null {
  // An older version on the computer is nothing that went wrong. The build translates
  // the text before it comes here.
  const said = contentText(given.children).trim();
  const props =
    given.variant === 'error' && [OLDER_COMPUTER, shown(OLDER_COMPUTER)].includes(said)
      ? { ...given, variant: 'info' as const }
      : given;
  const push = useAppStore((s) => s.pushUiNotice);
  const inWindow = useContext(InWindow);
  const stays = props.inline === true || inWindow;
  const published = useRef<string | null>(null);
  const latest = useRef(props);
  useEffect(() => {
    latest.current = props;
    if (stays) return;
    // JSX and callbacks are often recreated on a parent render. Only a new
    // message/severity emits an alert, so rerenders do not restart its lifetime.
    const identity = JSON.stringify([
      props.eventId,
      props.variant,
      props.role,
      contentText(props.children),
    ]);
    if (published.current === identity) return;
    published.current = identity;
    const text = contentText(props.children).trim();
    push({
      content: props.children,
      ...(text === '' ? {} : { text }),
      ...(props.variant === undefined ? {} : { variant: props.variant }),
      ...(props.role === undefined ? {} : { role: props.role }),
      ...(props.dismissLabel === undefined ? {} : { dismissLabel: props.dismissLabel }),
      ...(props.onDismiss === undefined
        ? {}
        : {
            onDismiss: () => {
              // Closing an older stacked message must not clear a newer one.
              if (published.current === identity) latest.current.onDismiss?.();
            },
          }),
    });
  });
  if (!stays) return null;
  // Said again it is a new message, also for a screen reader.
  return (
    <NoticeBody
      key={props.eventId}
      {...props}
      seek={props.inline !== true && props.variant !== undefined}
    />
  );
}

function NoticeBody({
  variant,
  onDismiss,
  dismissLabel,
  role,
  style,
  className,
  onAnimationEnd,
  onHold,
  onSeen,
  seek = false,
  children,
}: NoticeProps & {
  /** Whether the pointer or the keyboard is on it. */
  onHold?: (held: boolean) => void;
  /** Whether enough of it to read is in sight. */
  onSeen?: (seen: boolean) => void;
  /** Come into view: the button that was pressed can be far from it. */
  seek?: boolean;
}): React.JSX.Element {
  const own = useRef<HTMLDivElement>(null);
  const [on, setOn] = useState({ pointer: false, keyboard: false });
  const held = on.pointer || on.keyboard;
  useEffect(() => onHold?.(held), [held, onHold]);
  useEffect(() => {
    if (onSeen === undefined || own.current === null || !canWatch()) return;
    const watch = new IntersectionObserver(
      (entries) => {
        const last = entries.at(-1);
        // A long one in a small window is never there as a whole.
        if (last !== undefined)
          onSeen(last.intersectionRatio >= 0.5 || last.intersectionRect.height >= 80);
      },
      { threshold: [0, 0.25, 0.5, 0.75, 1] },
    );
    watch.observe(own.current);
    return () => watch.disconnect();
  }, [onSeen]);
  useEffect(() => {
    // Not there in every engine.
    if (seek)
      (own.current as Partial<Element> | null)?.scrollIntoView?.({ block: 'nearest' });
  }, [seek]);
  return (
    <div
      ref={own}
      {...(onHold !== undefined && {
        onPointerEnter: () => setOn((now) => ({ ...now, pointer: true })),
        onPointerLeave: () => setOn((now) => ({ ...now, pointer: false })),
        onFocus: () => setOn((now) => ({ ...now, keyboard: true })),
        onBlur: () => setOn((now) => ({ ...now, keyboard: false })),
      })}
      className={`notice${variant !== undefined ? ` ${variant}` : ''}${onDismiss !== undefined ? ' has-dismiss' : ''}${className !== undefined ? ` ${className}` : ''}`}
      role={role ?? (variant === 'error' ? 'alert' : 'status')}
      style={style}
      onAnimationEnd={onAnimationEnd}
    >
      {children}
      {onDismiss !== undefined && (
        <CloseButton
          variant="notice"
          label={dismissLabel ?? 'Dismiss message'}
          onClose={onDismiss}
        />
      )}
    </div>
  );
}

/** Not every engine can tell. There a message counts as seen. */
const canWatch = (): boolean => typeof IntersectionObserver !== 'undefined';

/** How long a message stays: long enough to read it, and longer for one that
 * tells of a problem or has a button. */
function lifetime({ variant, offers, text = '' }: UiNotice): number {
  const least =
    offers === true
      ? 30_000
      : variant === 'error'
        ? 15_000
        : variant === 'warn'
          ? 10_000
          : 5000;
  return Math.max(least, text.length * 60);
}

/** Long enough in front to have been read. One that came with the change of the
 * screen, such as what a button did that also leads there, has not been. */
const READ_MS = 1500;

/** Only says what was done, so a newer message takes its place for good. */
const isNews = ({ variant, offers }: UiNotice): boolean =>
  variant !== 'warn' && variant !== 'error' && offers !== true;

const dismiss = (notice: UiNotice): void => {
  useAppStore.getState().removeUiNotice(notice.id);
  notice.onDismiss?.();
};

function FloatingNotice({ notice }: { notice: UiNotice }): React.JSX.Element {
  const [held, setHeld] = useState(false);
  const [seen, setSeen] = useState(() => !canWatch());
  const hidden = useHidden();
  const revision = notice.revision ?? 0;
  // The revision whose exit started: publishing the same message again bumps
  // the revision, which cancels the exit and starts the lifetime over.
  const [exitingRevision, setExitingRevision] = useState<number | null>(null);
  const exiting = exitingRevision === revision;
  const setExiting = useCallback((): void => setExitingRevision(revision), [revision]);
  const dismissed = useRef(false);
  const finishExit = useCallback((): void => {
    if (dismissed.current) return;
    dismissed.current = true;
    dismiss(notice);
  }, [notice]);
  useEffect(() => {
    dismissed.current = false;
  }, [revision]);
  useEffect(() => {
    // Its time begins when it can be read.
    if (held || hidden || !seen) return;
    const timer = setTimeout(setExiting, lifetime(notice));
    return () => clearTimeout(timer);
  }, [held, hidden, seen, notice, setExiting]);
  useEffect(() => {
    if (!exiting) return;
    // Fallback for reduced motion or a missing animation event.
    const timer = setTimeout(finishExit, 200);
    return () => clearTimeout(timer);
  }, [exiting, finishExit]);
  return (
    <NoticeBody
      {...(notice.variant === undefined ? {} : { variant: notice.variant })}
      {...(notice.role === undefined ? {} : { role: notice.role })}
      {...(notice.dismissLabel === undefined
        ? {}
        : { dismissLabel: notice.dismissLabel })}
      onHold={setHeld}
      onSeen={setSeen}
      onAnimationEnd={(event) => {
        if (
          exiting &&
          event.target === event.currentTarget &&
          event.animationName === 'notice-exit'
        )
          finishExit();
      }}
      className={`floating-notice${exiting ? ' notice-exiting' : ''}`}
      {...(notice.variant === 'warn' ||
      notice.variant === 'error' ||
      notice.offers === true ||
      notice.onDismiss !== undefined
        ? {
            onDismiss: setExiting,
          }
        : {})}
    >
      {/* A repeat replaces only the text: the live region announces it again
          and it flashes once, while the Dismiss button keeps its focus. */}
      <span key={revision} className={revision > 0 ? 'notice-repeated' : undefined}>
        {notice.content}
      </span>
    </NoticeBody>
  );
}

/** One portal keeps feedback above the map and clipped panels, and at the foot of
 * the window on top while there is one: over it, it would cover its buttons. What
 * has nothing to do with the window waits until it is closed.
 *
 * Only the newest message is there. A problem that it covers comes back after it,
 * and another screen or window takes away what was read on the one before. */
export function NoticeHost(): React.JSX.Element | null {
  const all = useAppStore((s) => s.uiNotices);
  const view = useAppStore((s) => s.view);
  const place = useTopWindow();
  const hidden = useHidden();
  const notices = useMemo(
    () => (place === null ? all : all.filter((one) => one.waits !== true)),
    [all, place],
  );
  const front = notices.at(-1);
  const shownOnce = useRef(new WeakSet<UiNotice>());
  const read = useRef(new WeakSet<UiNotice>());
  useEffect(() => {
    if (front === undefined || hidden) return;
    shownOnce.current.add(front);
    const timer = setTimeout(() => read.current.add(front), READ_MS);
    return () => clearTimeout(timer);
  }, [front, hidden]);
  useEffect(() => {
    for (const one of useAppStore.getState().uiNotices)
      if (read.current.has(one)) dismiss(one);
  }, [view, place]);
  useEffect(() => {
    for (const one of notices.slice(0, -1))
      if (isNews(one) && shownOnce.current.has(one)) dismiss(one);
  }, [notices]);
  if (front === undefined) return null;
  return createPortal(
    <div
      className={`notice-stack${place === null ? '' : ' in-window'}`}
      role="region"
      aria-label="Messages"
    >
      <FloatingNotice key={front.id} notice={front} />
    </div>,
    place ?? document.body,
  );
}
