/**
 * Where something goes or comes from. Most of these are names, which stay as
 * they are: a folder called “Inbox” is not our Inbox. These few are words of the
 * app, and the engine writes them in English (`reach.rs`, `engine/steps.rs`).
 */
import { shown } from './language';

const OF_THE_APP: ReadonlySet<string> = new Set([
  'your Inbox',
  'a file that you choose',
  'a folder that you choose',
  'a program that you choose',
  'a service that you choose',
  'a workflow that is not here',
  'an AI service',
  'an Outlook mailbox that you choose',
  'an address from this run',
  'an address that you enter',
  'an app that you choose',
  'an export that you choose',
  'the Outlook mailbox that the mail came to',
  'the address it is started with',
  'the folder of the run',
  'the folder that Orchevia started in',
  'the mailbox that starts this workflow',
  'the one you choose',
  'where you get your alerts',
]);

export const placeWords = (place: string): string =>
  OF_THE_APP.has(place) ? shown(place) : place;

/** All places of one line. */
export const placesInWords = (places: readonly string[]): string =>
  places.map(placeWords).join(', ');
