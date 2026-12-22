/**
 * Rust's `str::trim`: Unicode White_Space only. JavaScript's `trim` also
 * removes U+FEFF and keeps U+0085, so text that both sides judge uses this.
 */
export function trimLikeRust(text: string): string {
  return text.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '');
}
