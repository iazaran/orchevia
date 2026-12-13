// Measure comparable, collapsed cards across grids, never the adjacent
// disclosures or independent panels (editor, report, notices, etc.).
const cards = [
  '.tool-grid > .tool-card',
  '.tool-grid > .automation-pair > .tool-card',
  '.tool-grid > .mcp-pair > .tool-card',
  '.usage-cards > .usage-card',
  '.home-col > .home-card',
].join(',');

export function alignCards(root: HTMLElement): void {
  const items = Array.from(root.querySelectorAll<HTMLElement>(cards));
  // Batch writes, then one layout read for the group. Clear the previous
  // floor first so shorter text and a wider window let the cards shrink.
  for (const card of items) card.style.removeProperty('min-height');
  const tallest = items.reduce((height, card) => Math.max(height, card.offsetHeight), 0);
  if (tallest > 0 && items.length > 1)
    for (const card of items) card.style.minHeight = String(tallest) + 'px';
}

export function watchCardLayout(root: HTMLElement): () => void {
  let frame = 0;
  const schedule = (): void => {
    if (!frame)
      frame = requestAnimationFrame(() => {
        frame = 0;
        alignCards(root);
      });
  };
  const observer = new MutationObserver((changes) => {
    // A clock ticking in a running step should not measure all the cards.
    if (
      changes.some(
        (c) => c.type === 'childList' || c.target.parentElement?.closest(cards),
      )
    )
      schedule();
  });
  observer.observe(root, { subtree: true, childList: true, characterData: true });
  let width = 0;
  const resize =
    typeof ResizeObserver === 'undefined'
      ? null
      : new ResizeObserver(([entry]) => {
          if (entry && entry.contentRect.width !== width) {
            width = entry.contentRect.width;
            schedule();
          }
        });
  resize?.observe(root);
  const fonts = 'fonts' in document ? document.fonts : null;
  fonts?.addEventListener('loadingdone', schedule);
  root.addEventListener('load', schedule, true);
  schedule();
  return () => {
    observer.disconnect();
    resize?.disconnect();
    fonts?.removeEventListener('loadingdone', schedule);
    root.removeEventListener('load', schedule, true);
    if (frame) cancelAnimationFrame(frame);
  };
}
