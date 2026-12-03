/**
 * `name`, or `name (2)`, `name (3)`… when one of `taken` already reads the
 * same (case and surrounding spaces ignored), so two items never look alike
 * in a list or picker.
 */
export function uniqueName(name: string, taken: Iterable<string>): string {
  const key = (n: string): string => n.trim().toLowerCase();
  const used = new Set([...taken].map(key));
  if (!used.has(key(name))) return name;
  const base = name.trim();
  for (let n = 2; ; n += 1) {
    const candidate = `${base} (${String(n)})`;
    if (!used.has(key(candidate))) return candidate;
  }
}
