import { openClickedLink } from './Markdown';

/** A place that opens in the browser, after showing where it goes. */
export const OutsideLink = ({
  url,
  children,
}: {
  url: string;
  children: React.ReactNode;
}): React.JSX.Element => (
  <a href={url} onClick={openClickedLink}>
    {children}
  </a>
);
