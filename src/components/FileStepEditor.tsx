// The settings of a step that reads or writes a file (v1.2.0).
import { useId, useState } from 'react';
import {
  filePath,
  fileProblems,
  isTableFile,
  joinPlace,
  splitPlace,
  writesFile,
  type FileAction,
  type FileWork,
} from '../lib/file-step';
import type { InvoiceWork } from '../lib/invoice-step';
import { originsOf } from '../lib/outside';
import type { NodeConfig, Workflow, WorkflowNode } from '../lib/workflow';
import { BrowseButton, DirPicker } from './DirPicker';
import { InsertValue } from './InsertValue';
import { ValueText } from './ValueText';
import { CheckSettings, MakeSettings } from './InvoiceSettings';
import { Notice } from './Notice';
import { useSampleValues } from './PlainStepEditors';
import { RecordSettings } from './RecordSettings';

const ACTIONS: { value: FileAction; label: string }[] = [
  { value: 'save', label: 'Save a text as a file' },
  { value: 'add', label: 'Add to a file or a table' },
  { value: 'record', label: 'Keep records in a table' },
  { value: 'read', label: 'Read a file' },
  { value: 'list', label: 'List the files of a folder' },
  { value: 'invoice', label: 'Read and check e-invoices' },
  { value: 'makeInvoice', label: 'Make an e-invoice' },
];

const HINTS: Record<FileAction, string> = {
  read: 'For texts, notes, web pages and CSV tables of up to 2 MB. For a PDF, a Word file or a picture, use an AI step and write the path in its task.',
  list: 'Gives a list with the name, path, size and date of each file, newest first. A next step can take only the new ones.',
  save: 'The file is made in this folder. Leave the folder empty to use the folder of this workflow, which the run page shows.',
  record:
    'For invoices, orders, bookings and the like. Each record gets one row, also when it comes twice. You look at what is changed, unusual, not clear or not complete.',
  invoice:
    'For e-invoices: XML files in UBL or CII, and PDF files that carry one, such as Factur-X and ZUGFeRD. An ordinary PDF or a scan is not an e-invoice, so use an AI step for those.',
  makeInvoice:
    'Makes an XML file from your data and checks it before it is saved. If there is a file with this name already, the new one gets a number.',
  add: 'A text gets new lines at its end. A CSV table gets new rows: each field goes into the column with the same name. If there is no file yet, it is made.',
};

const isInvoice = (action: FileAction): boolean =>
  action === 'invoice' || action === 'makeInvoice';

export function FileStepEditor({
  workflow,
  node,
  onChange,
}: {
  workflow: Workflow;
  node: WorkflowNode;
  onChange: (config: NodeConfig) => void;
}): React.JSX.Element {
  const id = useId();
  const work: FileWork = node.config.file ?? { action: 'read', path: '' };
  const vars = useSampleValues(workflow);
  // What is typed, as long as it still means the stored path: a `/` at the
  // end of a folder would otherwise go away while someone types on.
  const [typed, setTyped] = useState({ folder: '', name: '' });
  const parts =
    joinPlace(typed.folder, typed.name) === work.path ? typed : splitPlace(work.path);

  const save = (patch: Partial<FileWork>): void => {
    const next: FileWork = { ...work, ...patch };
    if (next.replace !== true || next.action !== 'save') delete next.replace;
    if (next.action !== 'record') delete next.records;
    if (!isInvoice(next.action)) delete next.invoice;
    onChange({ ...node.config, file: next });
  };
  const place = (next: Partial<typeof typed>): void => {
    const both = { ...parts, ...next };
    setTyped(both);
    save({ path: joinPlace(both.folder, both.name) });
  };

  // Only a workflow from elsewhere has a folder just for this step.
  const own = (node.config.workingDir ?? '').trim();
  const text = work.text ?? '';
  const writes = writesFile(work);
  const isRecord = work.action === 'record';
  const makes = work.action === 'makeInvoice';
  const ofInvoice = {
    workflow,
    nodeId: node.id,
    work: work.invoice ?? {},
    text,
    onText: (next: string): void => save({ text: next }),
    onChange: (invoice: InvoiceWork | undefined): void => {
      const { invoice: _before, ...rest } = work;
      onChange({
        ...node.config,
        file: invoice === undefined ? rest : { ...rest, invoice },
      });
    },
  };
  let example = '';
  if (
    writes &&
    work.path.includes('{{') &&
    fileProblems({ action: isRecord ? 'add' : work.action, path: work.path, text: 'x' })
      .length === 0
  )
    try {
      example = filePath(work, originsOf(workflow, []), vars);
    } catch {
      // A value that no run has given yet.
    }

  return (
    <>
      <div className="field">
        <label className="field-label" htmlFor={`${id}-action`}>
          What to do
        </label>
        <select
          id={`${id}-action`}
          className="input"
          value={work.action}
          onChange={(e) => save({ action: e.target.value as FileAction })}
        >
          {ACTIONS.map(({ value, label }) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
        <span className="field-hint">{HINTS[work.action]}</span>
      </div>

      {own !== '' && (
        <Notice inline variant="warn">
          This step has a folder of its own: <code>{own}</code>. A name or folder without
          a whole path is looked for there, not in the folder of the workflow.{' '}
          <button
            type="button"
            className="btn btn-ghost btn-inline"
            onClick={() => {
              const { workingDir: _own, ...config } = node.config;
              onChange(config);
            }}
          >
            Use the folder of the workflow
          </button>
        </Notice>
      )}

      {!writes && (
        <>
          <DirPicker
            id={`${id}-path`}
            label={
              work.action === 'list'
                ? 'The folder'
                : work.action === 'invoice'
                  ? 'The e-invoice, or a folder with e-invoices'
                  : 'The file'
            }
            pick={work.action === 'read' ? 'file' : 'folder'}
            example={work.action === 'read' ? 'notes.txt' : 'Downloads'}
            value={work.path}
            onChange={(path) => save({ path: path.trim() })}
          />
          {work.action === 'invoice' && (
            <BrowseButton
              pick="file"
              text="Choose one file…"
              label="Choose one e-invoice"
              onPicked={(path) => save({ path })}
            />
          )}
          <InsertValue
            workflow={workflow}
            nodeId={node.id}
            label="Use a file from a result or input…"
            text={work.path}
            onPick={(value) => save({ path: value })}
          />
          {work.action === 'invoice' && <CheckSettings {...ofInvoice} />}
        </>
      )}

      {writes && (
        <>
          <DirPicker
            id={`${id}-folder`}
            label="Folder"
            placeholder={own === '' ? 'The folder of this workflow' : own}
            value={parts.folder}
            onChange={(folder) => place({ folder: folder.trim() })}
          />
          <div className="field">
            <label className="field-label" htmlFor={`${id}-name`}>
              {isRecord ? 'Name of the table' : 'Name of the file'}
            </label>
            <div className="step-row">
              <input
                id={`${id}-name`}
                className="input"
                placeholder={
                  makes
                    ? 'Invoice.xml'
                    : work.action === 'save'
                      ? 'Notes.md'
                      : 'Invoices.csv'
                }
                value={parts.name}
                onChange={(e) => place({ name: e.target.value.replace(/[/\\]/g, '-') })}
              />
              {work.action !== 'save' && !makes && (
                <BrowseButton
                  pick="file"
                  text="Choose…"
                  label={isRecord ? 'Choose a table' : 'Choose a file to add to'}
                  onPicked={(path) => place(splitPlace(path))}
                />
              )}
            </div>
            <InsertValue
              workflow={workflow}
              nodeId={node.id}
              label="Put a date, result or input in the name…"
              text={parts.name}
              onPick={(value) => {
                const dot = /\.[A-Za-z0-9]{1,5}$/.exec(parts.name)?.index;
                const at = dot ?? parts.name.length;
                const start = parts.name.slice(0, at);
                place({
                  name: `${start}${start === '' || start.endsWith(' ') ? '' : ' '}${value}${parts.name.slice(at)}`,
                });
              }}
            />
            {example !== '' && (
              <span className="field-hint" style={{ overflowWrap: 'anywhere' }}>
                For example: {example}
              </span>
            )}
          </div>
          {work.action === 'save' && (
            <div className="field">
              <label className="field-label" htmlFor={`${id}-same`}>
                If there is a file with this name
              </label>
              <select
                id={`${id}-same`}
                className="input"
                value={work.replace === true ? 'replace' : 'keep'}
                onChange={(e) => save({ replace: e.target.value === 'replace' })}
              >
                <option value="keep">Keep it, and give the new one a number</option>
                <option value="replace">Save over it</option>
              </select>
            </div>
          )}
          {makes && <MakeSettings {...ofInvoice} vars={vars} />}
          {!makes && (
            <div className="field">
              <label className="field-label" htmlFor={`${id}-text`}>
                {isRecord
                  ? 'Where the entries come from'
                  : work.action === 'add'
                    ? 'What to add'
                    : 'What goes into the file'}
              </label>
              <ValueText
                workflow={workflow}
                nodeId={node.id}
                id={`${id}-text`}
                className="textarea"
                rows={isRecord ? 2 : 6}
                value={text}
                onChange={(next) => save({ text: next })}
              />
              <InsertValue
                workflow={workflow}
                nodeId={node.id}
                text={text}
                onPick={(value) =>
                  save({
                    text:
                      text === '' || /\s$/.test(text) ? text + value : `${text} ${value}`,
                  })
                }
              />
              {isRecord && (
                <span className="field-hint">
                  Use the result of a step before this one. An AI step can give a list as
                  JSON, with a name for each value and the values as they are written in
                  the source. A table works too, with the names in its first line.
                </span>
              )}
              {!isRecord && isTableFile(work.path) && (
                <span className="field-hint">
                  For a table, give it a list. Ask the AI step before for JSON with the
                  names of your columns, or use the result of “Work on a list”.
                </span>
              )}
            </div>
          )}
          {isRecord && (
            <RecordSettings
              work={work.records ?? { fields: [] }}
              text={text}
              vars={vars}
              onChange={(records) => save({ records })}
            />
          )}
        </>
      )}
    </>
  );
}
