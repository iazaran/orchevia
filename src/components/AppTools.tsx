// Which tools of an app an AI may use: all of them, or only those that a person
// chose (v1.3.0). The core holds to it before the model gets the tools and for
// every call (`direct/tools.rs`).
import { useCallback, useEffect, useId, useState } from 'react';
import { getBackend } from '../lib/backend';
import { errorMessage } from '../lib/errors';
import type { KnownTool, McpServerConfig, RememberedTools } from '../lib/integrations';
import { computerMessage } from '../lib/lookout';
import { Notice } from './Notice';
import { Segmented } from './Segmented';
import './AppTools.css';

const CHOICES = [
  { value: 'all', label: 'All tools' },
  { value: 'some', label: 'Only some tools' },
] as const;

/** From here on a list has a field to search in it. */
const LONG = 8;

export interface KnownTools {
  /** By the id of the app. `null` until they were read, which an older computer
   * cannot do. It would drop the choice and allow every tool. */
  lists: Record<string, RememberedTools> | null;
  error: string | null;
  read: () => Promise<void>;
}

/** Mirrors `MAX_KEPT` in `draft_context.rs`. */
const KEPT_TOOLS = 500;
/** What a setup of an AI can name. */
const PLAIN_NAME = /^[^\s,()]{1,128}$/;

/** What Orchevia remembers of the tools of all apps. Starts none of them. */
export function useKnownTools(wanted: boolean): KnownTools {
  const [lists, setLists] = useState<KnownTools['lists']>(null);
  const [error, setError] = useState<string | null>(null);
  const read = useCallback(
    () =>
      getBackend()
        .rememberedMcpTools()
        .then(
          (found) => {
            setLists(found);
            setError(null);
          },
          (err: unknown) => {
            setError(computerMessage(err));
          },
        ),
    [],
  );
  useEffect(() => {
    if (wanted) void read();
  }, [wanted, read]);
  return { lists, error, read };
}

export function AppTools({
  app,
  chosen,
  known,
  onChange,
}: {
  app: McpServerConfig;
  /** The names of the only tools that it may use. Absent: all of them. */
  chosen: readonly string[] | undefined;
  known: KnownTools;
  onChange: (chosen: string[] | undefined) => void;
}): React.JSX.Element {
  const id = useId();
  const [filter, setFilter] = useState('');
  const [looking, setLooking] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const choice = chosen === undefined ? 'all' : 'some';
  /** All that it answered now. Orchevia keeps only the first of a long list. */
  const [answered, setAnswered] = useState<KnownTool[]>([]);
  const kept = known.lists?.[app.id]?.tools;
  const keptNames = new Set(kept?.map((tool) => tool.name));
  const listed = kept && [
    ...kept,
    ...answered.filter(({ name }) => !keptNames.has(name) && PLAIN_NAME.test(name)),
  ];
  const names = new Set(listed?.map((tool) => tool.name));
  const isCut = (kept?.length ?? 0) >= KEPT_TOOLS && answered.length === 0;
  // What was chosen stays in sight, also when the app does not have it any more.
  const tools = [
    ...(chosen ?? []).filter((name) => !names.has(name)).map((name) => ({ name })),
    ...(listed ?? []),
  ].map((tool) => ({ about: '', saysReadsOnly: false, ...tool }));
  const query = filter.trim().toLowerCase();
  const shownTools = tools.filter((tool) =>
    `${tool.name} ${tool.about}`.toLowerCase().includes(query),
  );

  const look = async (): Promise<void> => {
    setLooking(true);
    setProblem(null);
    try {
      const found = await getBackend().mcpListTools(app.id);
      await known.read();
      setAnswered(
        found.map(({ name, description, saysReadsOnly = false }) => ({
          name,
          about: (description.split('\n')[0] ?? '').slice(0, 120),
          saysReadsOnly,
        })),
      );
    } catch (err) {
      setProblem(errorMessage(err));
    } finally {
      setLooking(false);
    }
  };

  return (
    <div className="sub-fields app-tools">
      <Segmented
        label={`Tools of ${app.name}`}
        size="small"
        value={choice}
        options={CHOICES}
        disabled={known.lists === null && chosen === undefined}
        onChange={(next) => onChange(next === 'all' ? undefined : [])}
      />
      {known.error !== null && (
        <span className="field-hint">
          Single tools cannot be chosen now. {known.error}{' '}
          <button
            type="button"
            className="btn btn-ghost btn-inline"
            onClick={() => void known.read()}
          >
            Try again
          </button>
        </span>
      )}
      {chosen === undefined ? (
        <span className="field-hint">
          This includes tools that change something and tools that the app adds later.
        </span>
      ) : (
        <>
          <span className="field-hint">
            A tool that the app adds later is not allowed until you choose it here.
          </span>
          {tools.length > LONG && (
            <input
              className="input"
              type="search"
              value={filter}
              placeholder="Find a tool"
              aria-label={`Find a tool of ${app.name}`}
              onChange={(e) => {
                setFilter(e.target.value);
              }}
            />
          )}
          {shownTools.length > 0 && (
            <ul className="app-tools-list" aria-label={`Tools of ${app.name}`}>
              {shownTools.map((tool, at) => (
                <li key={tool.name}>
                  <label className="check-row">
                    <input
                      type="checkbox"
                      checked={chosen.includes(tool.name)}
                      aria-describedby={`${id}-${String(at)}`}
                      onChange={(e) => {
                        onChange(
                          e.target.checked
                            ? [...chosen, tool.name]
                            : chosen.filter((one) => one !== tool.name),
                        );
                      }}
                    />
                    <code>{tool.name}</code>
                  </label>
                  <span className="field-hint" id={`${id}-${String(at)}`}>
                    {tool.about}
                    {tool.saysReadsOnly && (
                      <>
                        {tool.about === '' ? '' : ' · '}
                        <span>The app says that it only reads.</span>
                      </>
                    )}
                    {listed !== undefined && !isCut && !names.has(tool.name) && (
                      <span>
                        The app did not have this tool when Orchevia last looked. A step
                        stops before it starts until you take it out.
                      </span>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {tools.length > 0 && shownTools.length === 0 && (
            <span className="field-hint">No tool fits “{filter.trim()}”.</span>
          )}
          <span className="field-hint" role="status">
            {looking
              ? 'Starting the app and reading its tools…'
              : listed === undefined
                ? known.lists !== null &&
                  'Orchevia does not know the tools of this app yet.'
                : `${String(chosen.length)} of ${String(tools.length)} tools are chosen.`}
          </span>
          {tools.some((tool) => tool.saysReadsOnly) && (
            <span className="field-hint">
              Orchevia cannot check what an app says about its tools.
            </span>
          )}
          <div>
            <button
              type="button"
              className="btn btn-inline"
              disabled={looking}
              onClick={() => void look()}
            >
              {listed === undefined ? 'Look for its tools' : 'Look again'}
            </button>
          </div>
          {problem !== null && (
            <Notice inline variant="warn">
              {problem}
            </Notice>
          )}
        </>
      )}
    </div>
  );
}
