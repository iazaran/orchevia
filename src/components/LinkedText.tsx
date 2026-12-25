import { webLinkOk } from '../lib/updates';
import { askToOpen } from './openLink';
import './Lookout.css';

/**
 * A plain text as it was written. A line that is only a web address can be
 * opened, after showing where it goes. Nothing else in it has a meaning.
 */
export function LinkedText({ text }: { text: string }): React.JSX.Element {
  return (
    <>
      {text.split('\n').map((line, index) => (
        <span key={index} dir="auto" className="linked-line">
          {/^https?:\/\//i.test(line) && webLinkOk(line) ? (
            <a
              href={line}
              onClick={(event) => {
                event.preventDefault();
                askToOpen(line);
              }}
            >
              {line}
            </a>
          ) : (
            line
          )}
        </span>
      ))}
    </>
  );
}
