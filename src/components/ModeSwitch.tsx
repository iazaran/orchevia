import { setUiMode, useUiMode, type UiMode } from '../lib/ui-mode';
import { Segmented } from './Segmented';

/** Simple or advanced: how much is shown at once, never what a workflow does. */
export function ModeSwitch({ size }: { size?: 'small' }): React.JSX.Element {
  const mode = useUiMode();
  return (
    <Segmented<UiMode>
      label="How much to show"
      className="segmented-fill"
      {...(size !== undefined && { size })}
      value={mode}
      onChange={setUiMode}
      options={[
        {
          value: 'simple',
          label: 'Simple',
          title: 'Shows what most people need. Everything else is one click away.',
        },
        {
          value: 'advanced',
          label: 'Advanced',
          title: 'Shows every setting at once.',
        },
      ]}
    />
  );
}
