/**
 * Guarded localStorage access. Storage can be blocked (private mode, embeds);
 * every read/write here is non-fatal by design — do not wrap these in
 * try/catch at call sites.
 */

let scope = '';
const session = new Map<string, string>();
export function scopeStorage(prefix: string): void {
  scope = prefix + ':';
}
/** `shared`: one value for this browser, whichever computer it is paired with. */
export function readLocal(key: string, shared = false): string | null {
  try {
    if (shared) return localStorage.getItem(key);
    if (scope && key === 'orchevia.genRepo.v1') return session.get(scope + key) ?? null;
    return localStorage.getItem(scope + key);
  } catch {
    return null;
  }
}

export function writeLocal(key: string, value: string, shared = false): void {
  try {
    if (shared) {
      localStorage.setItem(key, value);
      return;
    }
    if (scope && key === 'orchevia.genRepo.v1') {
      session.set(scope + key, value);
      return;
    }
    localStorage.setItem(scope + key, value);
  } catch {
    // Storage blocked: non-fatal.
  }
}
