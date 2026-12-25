import { useRef, useState } from 'react';
import {
  cleanPaths,
  inputFiles,
  listedFiles,
  listOfFiles,
  MAX_INPUT_FILES,
} from '../lib/workflow';
import { CloseButton } from './CloseButton';
import { BrowseButton, canBrowse } from './DirPicker';
import './FilesField.css';

/** The files that a person picked, each with a button that takes it away. */
export function PickedFiles({
  label,
  files,
  onRemove,
  disabled = false,
}: {
  label: string;
  files: readonly string[];
  onRemove: (path: string) => void;
  disabled?: boolean;
}): React.JSX.Element | null {
  if (files.length === 0) return null;
  return (
    <ul className="files-picked" aria-label={label}>
      {files.map((path) => {
        const name = path.split(/[\\/]/).at(-1) ?? path;
        return (
          <li key={path}>
            <span title={path} dir="auto">
              <strong>{name}</strong>
              <small className="field-hint">
                {path.slice(0, path.length - name.length)}
              </small>
            </span>
            <CloseButton
              variant="ghost"
              label={`Remove ${name}`}
              disabled={disabled}
              onClose={() => onRemove(path)}
            />
          </li>
        );
      })}
    </ul>
  );
}

/** Several files that a person picks one by one, or writes one in each line. */
export function FilesField({
  id,
  label,
  value,
  onChange,
  refuse,
  disabled = false,
  describedBy,
  required = false,
}: {
  id: string;
  label: string;
  /** A list, or one path in each line (`inputFiles`). */
  value: string;
  onChange: (value: string) => void;
  refuse?: ((path: string) => string | null) | undefined;
  disabled?: boolean;
  describedBy?: string | undefined;
  required?: boolean | undefined;
}): React.JSX.Element {
  // Where nothing can be picked, the paths are all there is.
  const [writes, setWrites] = useState(!canBrowse());
  // Whether the person wrote, and did not only look.
  const written = useRef(false);
  const files = inputFiles(value);
  const described = describedBy === undefined ? {} : { 'aria-describedby': describedBy };
  const keep = (next: string[]): void => onChange(listOfFiles([...new Set(next)]));
  return (
    <div
      className="files-field"
      // A button cannot say itself that it is needed (`goToMissing`).
      data-needs={required && !writes && files.length === 0 ? id : undefined}
    >
      {writes ? (
        <textarea
          id={id}
          className="textarea"
          rows={Math.min(8, Math.max(3, files.length + 1))}
          value={listedFiles(value)?.join('\n') ?? value}
          placeholder="The full path of a file, one in each line"
          disabled={disabled}
          aria-required={required || undefined}
          spellCheck={false}
          onChange={(e) => {
            written.current = true;
            onChange(e.target.value);
          }}
          onBlur={() => {
            if (!written.current) return;
            written.current = false;
            const list = cleanPaths('files', value);
            if (list !== value) onChange(list);
          }}
          {...described}
        />
      ) : (
        <PickedFiles
          label={`Files for ${label}`}
          files={files}
          disabled={disabled}
          onRemove={(path) => {
            // The button goes with its file, so the focus moves on.
            document.getElementById(id)?.focus({ preventScroll: true });
            keep(files.filter((one) => one !== path));
          }}
        />
      )}
      {canBrowse() && (
        <div className="step-row">
          {!writes && (
            <BrowseButton
              id={id}
              pick="files"
              value={files.at(-1) ?? ''}
              disabled={disabled}
              label={
                files.length === 0
                  ? `Choose files for ${label}`
                  : `Add files for ${label}`
              }
              text={files.length === 0 ? 'Choose files…' : 'Add files…'}
              onPicked={(path) => keep([...files, path])}
              onPickedAll={(paths) => keep([...files, ...paths])}
              {...(refuse === undefined ? {} : { refuse })}
            />
          )}
          <button
            type="button"
            className="btn btn-ghost btn-inline"
            disabled={disabled}
            onClick={() => setWrites(!writes)}
          >
            {writes ? 'Show them as a list' : 'Write the paths'}
          </button>
        </div>
      )}
      {files.length > MAX_INPUT_FILES && (
        <span className="field-hint" role="alert">
          These are {files.length} files, and {MAX_INPUT_FILES} is the most. Use a
          workflow that asks for a folder instead.
        </span>
      )}
    </div>
  );
}
