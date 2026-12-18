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
export function readLocal(key: string): string | null {
  try {
    if (scope && key === 'orchevia.genRepo.v1') return session.get(scope + key) ?? null;
    return localStorage.getItem(scope + key);
  } catch {
    return null;
  }
}

export function writeLocal(key: string, value: string): void {
  try {
    if (scope && key === 'orchevia.genRepo.v1') {
      session.set(scope + key, value);
      return;
    }
    localStorage.setItem(scope + key, value);
  } catch {
    // Storage blocked: non-fatal.
  }
}
