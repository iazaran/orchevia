/**
 * Saved keys: the API keys and tokens of online services. A value goes to the
 * credential store of this computer and never comes back to the interface.
 * Mirrors the checks of `crates/core/src/keys.rs`.
 */

export interface KeyInfo {
  name: string;
  /** Where a step may send it. Empty for a key that only apps use. */
  hosts: string[];
  /** The last characters of a long key, to tell two apart. */
  ending: string;
  updatedAt: string;
}

/** Where the app lists the keys, without their values. */
export const KEYS_SETTING = 'keys.list';
export const MAX_KEYS = 100;
export const MAX_KEY_HOSTS = 10;

/** Why a name cannot be used. Mirrors Rust `name_problem`. */
export function keyNameProblem(name: string): string | null {
  return /^[A-Za-z][A-Za-z0-9_-]{0,39}$/.test(name)
    ? null
    : "A key name starts with a letter and has up to 40 letters, digits, '-' or '_'.";
}

/** A host from what a person wrote or pasted; null when it is none. */
export function cleanHost(text: string): string | null {
  const bare = text.trim().toLowerCase();
  const rest = bare.includes('://') ? bare.slice(bare.indexOf('://') + 3) : bare;
  const host = (rest.split(/[/?#]/)[0] ?? '').replace(/:\d*$/, '');
  const name = host.startsWith('*.') ? host.slice(2) : host;
  const labels = name.split('.');
  const fits =
    host.length <= 253 &&
    labels.every((label) => /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(label)) &&
    // `*.com` would be half of the internet.
    (host === name || labels.length > 1);
  return fits ? host : null;
}

/** Whether a key may go to this host. Mirrors Rust `may_go_to`. */
export function keyMayGoTo(hosts: readonly string[], host: string): boolean {
  const wanted = host.toLowerCase();
  return hosts.some((allowed) =>
    allowed.startsWith('*.')
      ? wanted.endsWith(allowed.slice(1)) && wanted.length > allowed.length - 1
      : allowed === wanted,
  );
}

/** Enough to recognise a long key, and nothing of a short one. */
export function keyEnding(value: string): string {
  const letters = Array.from(value);
  return letters.length < 16 ? '' : letters.slice(-4).join('');
}

/** A name for an environment variable. Mirrors Rust `variable_name_ok`. */
export function variableNameOk(name: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]{0,99}$/.test(name);
}

/** The host of a web address, when it is fixed in the step. */
export function fixedHost(url: string): string | null {
  const match = /^https?:\/\/([^/?#]*)/i.exec(url.trim());
  const host = match?.[1] ?? '';
  return host === '' || host.includes('{{') ? null : cleanHost(host);
}
