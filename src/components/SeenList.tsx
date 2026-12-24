import { dayOrTime, type Seen } from '../lib/lookout';
import { formatBytes } from '../lib/outputs';
import { formatTime } from '../lib/time';
import { askToOpen } from './openLink';
import './Lookout.css';

/** Files or headlines, one below the other, with what is known about each. */
export function SeenList({
  label,
  items,
  total,
  fresh = false,
}: {
  label: string;
  items: Seen[];
  /** All of them; the list may hold only the first ones. */
  total: number;
  fresh?: boolean;
}): React.JSX.Element {
  const more = total - items.length;
  return (
    <>
      <ul className={`seen-list${fresh ? ' is-fresh' : ''}`} aria-label={label}>
        {items.map((item, index) => (
          // Two headlines may be the same.
          <li key={`${item.link ?? item.name} ${String(index)}`}>
            <span className="seen-name" dir="auto">
              {item.link === undefined ? (
                item.name
              ) : (
                <a
                  href={item.link}
                  onClick={(event) => {
                    event.preventDefault();
                    askToOpen(item.link ?? '');
                  }}
                >
                  {item.name}
                </a>
              )}
            </span>
            <span className="seen-facts">
              {item.newVersion === true && <span className="seen-mark">New version</span>}
              {item.size !== undefined && <span>{formatBytes(item.size)}</span>}
              {item.date !== undefined && (
                <time dateTime={item.date} title={formatTime(item.date)}>
                  {dayOrTime(item.date)}
                </time>
              )}
            </span>
          </li>
        ))}
      </ul>
      {more > 0 && (
        <p className="field-hint">
          {more === 1 ? 'And 1 more.' : `And ${String(more)} more.`}
        </p>
      )}
    </>
  );
}
