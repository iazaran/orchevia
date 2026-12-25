import type { EarlierTry } from '../lib/exact';
import { Notice } from './Notice';
import { OutsideLink } from './OutsideLink';
import { SettleButtons } from './SettleButtons';

/** What a look says about the try, and what a yes does now. */
const WORDS: Record<EarlierTry['found'], string> = {
  there: 'Orchevia looked, and it is there. It is not done a second time.',
  notThere:
    'Orchevia looked, and it is not there. After your yes, Orchevia looks once more, and does it only when it is still not there.',
  nobodyKnows:
    'Nobody can tell whether it is there, so nothing is done yet. Look there, then say what you see. After that you can decide.',
  harmless:
    'After your yes, the same is done once more. When it is there already, that changes nothing.',
  atWork:
    'Another run is doing this right now, so nothing is done here. Wait until it is finished, then look again.',
};

/** Tries of an action whose answer got lost (`engine/earlier.rs`). */
export function EarlierTries({
  tries,
  locked,
  onSettled,
}: {
  tries: readonly EarlierTry[];
  locked: boolean;
  /** Absent: this person can only look. */
  onSettled?: () => void;
}): React.JSX.Element {
  return (
    <>
      {tries.map((one) => {
        const asks = one.found === 'nobodyKnows';
        return (
          <Notice
            key={one.line}
            inline
            variant={asks || one.found === 'atWork' ? 'warn' : 'info'}
            className="exact-notice exact-earlier"
          >
            <p>
              {one.target !== undefined && <strong dir="auto">{one.target}: </strong>}
              <strong>An earlier try did not get an answer.</strong> {WORDS[one.found]}
            </p>
            {one.why !== undefined && <p dir="auto">{one.why}</p>}
            {one.url?.startsWith('https://') === true && (
              <p>
                <OutsideLink url={one.url}>
                  {asks ? 'Look at what may be it' : 'Look at it'}
                </OutsideLink>
              </p>
            )}
            {asks && onSettled !== undefined && (
              <SettleButtons id={one.line} locked={locked} onSettled={onSettled} />
            )}
          </Notice>
        );
      })}
    </>
  );
}
