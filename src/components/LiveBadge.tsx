export function LiveBadge(): React.JSX.Element {
  return (
    <span className="live-badge" role="img" aria-label="Live run">
      <span className="live-dot" aria-hidden="true" />
      LIVE
    </span>
  );
}
