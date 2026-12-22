import { useMemo } from 'react';
import { encode } from 'uqr';

/**
 * A code that a phone camera opens. It is drawn here; no address leaves this
 * computer. Cameras need dark on light with a free edge, also in dark mode.
 */
export function QrCode({
  text,
  label,
}: {
  text: string;
  /** What scanning does, for people who cannot see it. */
  label: string;
}): React.JSX.Element {
  const { size, path } = useMemo(() => {
    const code = encode(text, { ecc: 'M', border: 3 });
    let drawn = '';
    code.data.forEach((row, y) => {
      row.forEach((dark, x) => {
        if (dark) drawn += `M${String(x)} ${String(y)}h1v1h-1z`;
      });
    });
    return { size: code.size, path: drawn };
  }, [text]);
  return (
    <svg
      className="qr-code"
      role="img"
      aria-label={label}
      viewBox={`0 0 ${String(size)} ${String(size)}`}
      shapeRendering="crispEdges"
    >
      <rect width={size} height={size} fill="#fff" />
      <path d={path} fill="#000" />
    </svg>
  );
}
