import { BrandMark } from './Icon';

export function WorkspaceLoader({
  children = 'Opening Orchevia…',
  opening = false,
}: {
  children?: string;
  opening?: boolean;
}): React.JSX.Element {
  return (
    <div
      className={'workspace-loader' + (opening ? ' workspace-opening' : '')}
      role="status"
    >
      <BrandMark />
      <span>{children}</span>
      <i aria-hidden="true" />
    </div>
  );
}
