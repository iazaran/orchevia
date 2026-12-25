import type { AgentProfile } from '../lib/agents';
import { opensFiles } from '../lib/do-once';
import { asksFirst, ruleProblem } from '../lib/picked-names';
import { MAX_INPUT_FILES } from '../lib/workflow';
import { useAppStore } from '../store';
import { BrowseButton, canBrowse } from './DirPicker';
import { PickedFiles } from './FilesField';
import { Notice } from './Notice';

/** The files that go with the task in the box of Home. */
export function TaskFiles({
  agent,
}: {
  /** Who does it now. */
  agent: AgentProfile | undefined;
}): React.JSX.Element | null {
  const files = useAppStore((s) => s.homeFiles);
  const appDefault = useAppStore((s) => s.agentPermissionDefault);
  const keep = (next: readonly string[]): void =>
    useAppStore.setState({ homeFiles: [...new Set(next)] });
  if (!canBrowse()) return null;
  return (
    <div className="home-files">
      <PickedFiles
        label="Files for the task"
        files={files}
        onRemove={(path) => keep(files.filter((one) => one !== path))}
      />
      <BrowseButton
        pick="files"
        value={files.at(-1) ?? ''}
        label="Add files for the task"
        text={files.length === 0 ? 'Add files…' : 'Add more files…'}
        className="btn btn-inline"
        refuse={(path) =>
          agent !== undefined && asksFirst(agent, appDefault) ? ruleProblem(path) : null
        }
        onPicked={(path) => keep([...files, path])}
        onPickedAll={(paths) => keep([...files, ...paths])}
      />
      {files.length > MAX_INPUT_FILES && (
        <Notice inline variant="warn">
          These are {files.length} files, and {MAX_INPUT_FILES} is the most.
        </Notice>
      )}
      {files.length > 0 && agent !== undefined && !opensFiles(agent) && (
        <Notice inline variant="warn">
          {agent.name} cannot open files. Choose another AI below, or paste the text into
          the box.
        </Notice>
      )}
    </div>
  );
}
