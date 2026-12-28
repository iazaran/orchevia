// The settings of the four steps that need no AI and no program: Web page or
// service, Work on a list, Wait and Send a message (v1.2.0).
import { Fragment, useEffect, useId, useRef, useState } from 'react';
import { languageOfResults, nameOfLanguage } from '../lib/answer-language';
import { getBackend } from '../lib/backend';
import {
  dataChangeProblems,
  dataFields,
  factCheckOf,
  looksLikeTable,
  needsValue,
  runDataChange,
  type Changed,
  type DataChange,
  type DataOp,
  type DataTest,
  type FieldPick,
  type ReadAs,
  type Total,
  type WriteAs,
} from '../lib/data-change';
import { errorMessage } from '../lib/errors';
import { currentLanguage, useWordsOf } from '../lib/language';
import { SEND_VALUES } from '../lib/invoice-step';
import { fixedHost } from '../lib/keys';
import { messageTarget, siteOf } from '../lib/plain-steps';
import { newRequest, signInOf, type ActionForm } from '../lib/services';
import { onTry, rememberTry, sampleValues, valuesBefore } from '../lib/step-values';
import { useNow } from '../lib/use-now';
import {
  noTry,
  webRequestProblems,
  type Pair,
  type WebAnswer,
  type WebAuth,
  type WebKeep,
  type WebMethod,
  type WebRequest,
} from '../lib/web-request';
import type { AppAction } from '../lib/business-apps';
import type { NodeConfig, Workflow, WorkflowNode } from '../lib/workflow';
import { LocalFields } from './AnswerLanguage';
import { AppStepEditor, BusinessAppButton } from './AppStepEditor';
import { confirmDialog } from './ConfirmDialog';
import { DurationField } from './DurationField';
import { FactCheckEditor } from './FactCheckEditor';
import { Fold } from './Fold';
import { InsertValue } from './InsertValue';
import { ValueText } from './ValueText';
import { ReplyDraftFields } from './ReplyDraft';
import { SendTo } from './SendTo';
import { DRAFT_ACCOUNT, DRAFT_MAIL } from '../lib/outlook';
import { KeyPicker } from './KeyPicker';
import { PickEditor } from './PickEditor';
import { CalcFields, DaysFields, MatchFields } from './RowEditors';
import { Notice } from './Notice';
import { Segmented } from './Segmented';
import { ServiceForm } from './ServiceForm';
import { InvoiceToSend } from './InvoiceSettings';
import { ServicePicker } from './ServicePicker';
import { WebsiteStepEditor } from './WebsiteStepEditor';

interface EditorProps {
  workflow: Workflow;
  node: WorkflowNode;
  onChange: (config: NodeConfig) => void;
}

const SHOWN = 4000;
const shortened = (text: string): string =>
  text.length > SHOWN ? `${text.slice(0, SHOWN)}\n…` : text;

/** Values from the last run and from **Try it**, for previews. */
export function useSampleValues(workflow: Workflow): Record<string, string> {
  const [vars, setVars] = useState<Record<string, string>>({});
  // Text of every step changes while someone types; the sample depends only
  // on which steps and inputs there are.
  const shape = [
    workflow.id,
    ...workflow.nodes.map((n) => n.id),
    ...(workflow.inputs ?? []).map((i) => `${i.name}=${i.default ?? ''}`),
  ].join('\n');
  useEffect(() => {
    let current = 0;
    let shown = true;
    const read = (): void => {
      const mine = ++current;
      void sampleValues(workflow).then((next) => {
        if (shown && mine === current) setVars(next);
      });
    };
    read();
    const stop = onTry(read);
    return () => {
      shown = false;
      stop();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shape]);
  return vars;
}

const KEEPS: { value: WebKeep; label: string; help: string }[] = [
  {
    value: 'text',
    label: 'The text to read',
    help: 'Menus, ads and page code are left out.',
  },
  {
    value: 'links',
    label: 'The text and its links',
    help: 'Every link keeps its address, for example to open the pages in a later step.',
  },
  {
    value: 'entries',
    label: 'The newest entries, as a list',
    help: 'For news sites, blogs, podcasts and YouTube channels. Paste the normal address; Orchevia finds the feed. Each entry has a title, link, date and summary.',
  },
  {
    value: 'raw',
    label: 'Everything exactly as it comes',
    help: 'For services that answer with data, and to keep the code of a page.',
  },
];

const METHODS: { value: WebMethod; label: string }[] = [
  { value: 'post', label: 'Add something new (POST)' },
  { value: 'put', label: 'Replace something (PUT)' },
  { value: 'patch', label: 'Change part of something (PATCH)' },
  { value: 'delete', label: 'Delete something (DELETE)' },
];

function PairsField({
  label,
  add,
  pairs,
  onChange,
  valuePlaceholder = '',
}: {
  label: string;
  add: string;
  pairs: readonly Pair[];
  onChange: (pairs: Pair[]) => void;
  valuePlaceholder?: string;
}): React.JSX.Element {
  const change = (index: number, patch: Partial<Pair>): void => {
    onChange(pairs.map((pair, i) => (i === index ? { ...pair, ...patch } : pair)));
  };
  return (
    <fieldset className="field step-pairs">
      <legend className="field-label">{label}</legend>
      {pairs.map((pair, index) => (
        <div className="step-row" key={index}>
          <input
            className="input"
            aria-label={`${label}: name ${String(index + 1)}`}
            placeholder="Name"
            value={pair.name}
            onChange={(e) => change(index, { name: e.target.value })}
          />
          <input
            className="input"
            aria-label={`${label}: value ${String(index + 1)}`}
            placeholder={valuePlaceholder || 'Value'}
            value={pair.value ?? ''}
            onChange={(e) => change(index, { value: e.target.value })}
          />
          <button
            type="button"
            className="btn btn-ghost"
            aria-label={`Remove ${pair.name || `line ${String(index + 1)}`}`}
            onClick={() => onChange(pairs.filter((_, i) => i !== index))}
          >
            Remove
          </button>
        </div>
      ))}
      <button
        type="button"
        className="btn btn-inline"
        onClick={() => onChange([...pairs, { name: '', value: '' }])}
      >
        {add}
      </button>
    </fieldset>
  );
}

type WebChoice = 'read' | 'send' | 'website';
const WEB_CHOICES: { value: WebChoice; label: string; title?: string }[] = [
  { value: 'read', label: 'Read' },
  { value: 'send', label: 'Send' },
  {
    value: 'website',
    label: 'Read a list I showed',
    title: 'From a website where you sign in and that you showed to Orchevia once',
  },
];

export function WebStepEditor({
  workflow,
  node,
  onChange,
}: EditorProps): React.JSX.Element {
  /** What the other side was, so that looking at one does not cost the other. */
  const other = useRef<Pick<NodeConfig, 'http' | 'website' | 'appAction'>>({});
  const { http, website, appAction, ...rest } = node.config;
  const turn = (next: Pick<NodeConfig, 'http' | 'website' | 'appAction'>): void => {
    other.current = {
      ...other.current,
      ...(http && { http }),
      ...(website && { website }),
      ...(appAction && { appAction }),
    };
    onChange({ ...rest, ...next });
  };
  if (appAction !== undefined)
    return (
      <AppStepEditor
        workflow={workflow}
        nodeId={node.id}
        action={appAction}
        onChange={(chosen) => onChange({ ...rest, appAction: chosen })}
        onOther={() => turn({ http: other.current.http ?? { url: '' } })}
      />
    );
  if (website === undefined)
    return (
      <RequestEditor
        workflow={workflow}
        node={node}
        onChange={onChange}
        onWebsite={() =>
          turn({ website: other.current.website ?? { exportId: '', name: '' } })
        }
        onApp={(chosen) => turn({ appAction: chosen })}
      />
    );
  return (
    <>
      <div className="field">
        <Segmented
          label="What this step does"
          value="website"
          options={WEB_CHOICES}
          onChange={(next) => {
            const before = other.current.http ?? { url: '' };
            if (next === 'read') turn({ http: before });
            if (next === 'send')
              turn({
                http: {
                  ...before,
                  method: 'post',
                  body: { type: 'json', text: '{\n  "text": ""\n}' },
                },
              });
          }}
        />
      </div>
      <WebsiteStepEditor
        key={node.id}
        workflowId={workflow.id}
        nodeId={node.id}
        website={website}
        onChange={(chosen) => onChange({ ...rest, website: chosen })}
      />
    </>
  );
}

function RequestEditor({
  workflow,
  node,
  onChange,
  onWebsite,
  onApp,
}: EditorProps & {
  onWebsite: () => void;
  onApp: (action: AppAction) => void;
}): React.JSX.Element {
  const id = useId();
  const request: WebRequest = node.config.http ?? { url: '' };
  const method = request.method ?? 'get';
  const sending = method !== 'get';
  /** What the step sent before it was switched to reading. */
  const sent = useRef<WebRequest | null>(null);
  /** An action that was chosen and not filled in yet. */
  const fresh = useRef('');
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState<WebAnswer | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [finding, setFinding] = useState(false);
  /** The fields of the request itself, for a step that has a form. */
  const [plain, setPlain] = useState(false);
  const set = (next: WebRequest): void => {
    onChange({ ...node.config, http: next });
  };
  /** Change fields; undefined removes one, so that defaults are not stored. */
  const patch = (changes: {
    [K in keyof WebRequest]?: WebRequest[K] | undefined;
  }): void => {
    // Once its request is edited by hand, a form no longer says what is sent.
    const own = Object.keys(changes).some((name) => name !== 'auth' && name !== 'keep');
    set(
      Object.fromEntries(
        Object.entries({
          ...request,
          ...(own ? { from: undefined } : {}),
          ...changes,
        }).filter(([, v]) => v !== undefined),
      ) as unknown as WebRequest,
    );
  };
  const now = useNow({ request, set });
  const pairs = (list: Pair[]): Pair[] | undefined =>
    list.length === 0 ? undefined : list;
  const host = fixedHost(request.url);
  const { auth, body } = request;
  const keep = request.keep ?? 'text';
  const wrong = webRequestProblems(request).some(([warning]) => !warning);

  const signIn = (type: string): void => {
    const key = auth?.key ?? '';
    const next: Record<string, WebAuth | undefined> = {
      bearer: { type: 'bearer', key },
      header: { type: 'header', key, name: 'X-Api-Key' },
      query: { type: 'query', key, name: 'api_key' },
      basic: { type: 'basic', key, user: '' },
    };
    patch({ auth: next[type] });
  };

  const tryIt = async (): Promise<void> => {
    if (
      sending &&
      !(await confirmDialog({
        title: 'Send this for real?',
        message: `This sends the content to ${siteOf(request.url)} now, as a run would.`,
        confirmLabel: 'Send it',
      }))
    )
      return;
    setBusy(true);
    setError(null);
    try {
      const got = await getBackend().tryWebRequest(request, await sampleValues(workflow));
      setAnswer(got);
      rememberTry(workflow.id, node.id, got.text);
    } catch (err) {
      setAnswer(null);
      setError(errorMessage(err));
    }
    setBusy(false);
  };

  const { from } = request;
  const keyField = (label: string): React.JSX.Element | null =>
    auth === undefined ? null : (
      <>
        <KeyPicker
          label={label}
          value={auth.key}
          host={host}
          suggestedName={
            from?.service ??
            (host ?? '')
              .split('.')
              .at(-2)
              ?.replace(/[^a-z0-9]/gi, '') ??
            ''
          }
          onChange={(key) => patch({ auth: { ...auth, key } })}
        />
        {auth.type === 'basic' && (
          <div className="field">
            <label className="field-label" htmlFor={`${id}-user`}>
              User name
            </label>
            <input
              id={`${id}-user`}
              className="input"
              value={auth.user}
              autoComplete="off"
              onChange={(e) => patch({ auth: { ...auth, user: e.target.value } })}
            />
          </div>
        )}
      </>
    );

  const replace = async (form: ActionForm): Promise<void> => {
    const next = newRequest(form, request);
    const filled =
      from === undefined
        ? request.url.trim() !== ''
        : JSON.stringify({ ...request, auth: null }) !== fresh.current;
    if (
      filled &&
      !(await confirmDialog({
        title: 'Replace what this step does?',
        message: `The step then does this: ${next.from?.name ?? ''}. What you filled in before goes. You can undo it.`,
        confirmLabel: 'Replace it',
      }))
    )
      return;
    fresh.current = JSON.stringify({ ...next, auth: null });
    setFinding(false);
    setPlain(false);
    setAnswer(null);
    setError(null);
    // The step can have changed while the question was open.
    now().set(newRequest(form, now().request));
  };

  const picker = finding && (
    <ServicePicker onClose={() => setFinding(false)} onPick={(form) => replace(form)} />
  );

  const technical = (from === undefined || plain) && (
    <>
      {from === undefined ? (
        <div className="field">
          <button type="button" className="btn" onClick={() => setFinding(true)}>
            Find a service by name
          </button>
          <span className="field-hint">
            Weather, holidays, WordPress, Notion and many more, as a simple form. Or enter
            a web address below.
          </span>
          <BusinessAppButton onPick={onApp} />
        </div>
      ) : (
        <div className="field">
          <button type="button" className="btn" onClick={() => setPlain(false)}>
            Back to the form
          </button>
          <span className="field-hint">
            This is what “{from.name}” sends. If you change it here, the step no longer
            has a form.
          </span>
        </div>
      )}
      <div className="field">
        <Segmented
          label="What this step does"
          value={sending ? 'send' : 'read'}
          options={WEB_CHOICES}
          onChange={(next) => {
            if (next === 'website') {
              onWebsite();
              return;
            }
            // Looking at the other side must not cost what was written here.
            if (next === 'send') {
              const before = sent.current;
              patch({
                method: before?.method ?? 'post',
                body: before?.body ?? { type: 'json', text: '{\n  "text": ""\n}' },
                keep: keep === 'entries' ? undefined : request.keep,
              });
            } else {
              sent.current = request;
              patch({ method: undefined, body: undefined });
            }
          }}
        />
      </div>
      <div className="field">
        <label className="field-label" htmlFor={`${id}-url`}>
          Web address
        </label>
        <input
          id={`${id}-url`}
          className="input"
          value={request.url}
          placeholder="https://www.example.com/news"
          spellCheck={false}
          onChange={(e) => patch({ url: e.target.value })}
          onBlur={() => {
            // `example.com/news` is what people type.
            const text = request.url.trim();
            if (/^[a-z0-9-]+(\.[a-z0-9-]+)+([/?#:]|$)/i.test(text))
              patch({ url: `https://${text}` });
          }}
        />
        <InsertValue
          workflow={workflow}
          nodeId={node.id}
          label="Use a result or input as the address…"
          text={request.url}
          onPick={(value) => patch({ url: request.url + value })}
        />
      </div>

      {sending && (
        <>
          <div className="field">
            <label className="field-label" htmlFor={`${id}-method`}>
              What it does there
            </label>
            <select
              id={`${id}-method`}
              className="input"
              value={method}
              onChange={(e) => {
                const found = METHODS.find((m) => m.value === e.target.value);
                if (found) patch({ method: found.value });
              }}
            >
              {METHODS.map((m) => (
                <option key={m.value} value={m.value}>
                  {m.label}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label className="field-label" htmlFor={`${id}-body`}>
              Content
            </label>
            <select
              id={`${id}-body`}
              className="input"
              value={body?.type ?? 'none'}
              onChange={(e) => {
                const text = body === undefined || body.type === 'form' ? '' : body.text;
                const { value } = e.target;
                patch({
                  body:
                    value === 'json'
                      ? { type: 'json', text: text || '{\n  "text": ""\n}' }
                      : value === 'form'
                        ? { type: 'form', fields: [{ name: '', value: '' }] }
                        : value === 'text'
                          ? { type: 'text', text }
                          : undefined,
                });
              }}
            >
              <option value="json">Data (JSON), what most services expect</option>
              <option value="form">Form fields</option>
              <option value="text">Plain text</option>
              <option value="none">Nothing</option>
            </select>
          </div>
          {body !== undefined && body.type !== 'form' && (
            <div className="field">
              <textarea
                className="textarea input-mono"
                rows={6}
                aria-label="Content to send"
                value={body.text}
                spellCheck={body.type === 'text'}
                onChange={(e) => patch({ body: { ...body, text: e.target.value } })}
              />
              <InsertValue
                workflow={workflow}
                nodeId={node.id}
                text={body.text}
                onPick={(value) => patch({ body: { ...body, text: body.text + value } })}
              />
              {body.type === 'json' && (
                <span className="field-hint">
                  Put results between quotes, such as{' '}
                  <code>{'"text": "{{node.write.output}}"'}</code>. Line breaks and quotes
                  inside them are handled for you.
                </span>
              )}
            </div>
          )}
          {body?.type === 'form' && (
            <PairsField
              label="Form fields"
              add="Add a field"
              pairs={body.fields}
              onChange={(fields) => patch({ body: { type: 'form', fields } })}
            />
          )}
        </>
      )}

      <div className="field">
        <label className="field-label" htmlFor={`${id}-keep`}>
          {sending ? 'What to keep of the answer' : 'What to keep'}
        </label>
        <select
          id={`${id}-keep`}
          className="input"
          value={keep}
          onChange={(e) => {
            const found = KEEPS.find((k) => k.value === e.target.value);
            if (found) patch({ keep: found.value === 'text' ? undefined : found.value });
          }}
        >
          {KEEPS.filter((k) => !sending || k.value !== 'entries').map((k) => (
            <option key={k.value} value={k.value}>
              {k.label}
            </option>
          ))}
        </select>
        <span className="field-hint">{KEEPS.find((k) => k.value === keep)?.help}</span>
      </div>

      <Fold
        className="step-more"
        open={
          auth !== undefined ||
          (request.query ?? []).length + (request.headers ?? []).length > 0
        }
      >
        <summary>Sign in and more options</summary>
        <div className="field">
          <label className="field-label" htmlFor={`${id}-auth`}>
            Sign in
          </label>
          <select
            id={`${id}-auth`}
            className="input"
            value={auth?.type ?? 'none'}
            onChange={(e) => signIn(e.target.value)}
          >
            <option value="none">Not needed</option>
            <option value="bearer">With a key or token (Bearer), the most common</option>
            <option value="header">With a key in a header</option>
            <option value="query">With a key in the address</option>
            <option value="basic">With a user name and a password or key</option>
          </select>
          <span className="field-hint">
            The help pages of the service say which one it needs.
          </span>
        </div>
        {auth !== undefined && (
          <>
            {keyField('Saved key')}
            {(auth.type === 'header' || auth.type === 'query') && (
              <div className="field">
                <label className="field-label" htmlFor={`${id}-auth-name`}>
                  {auth.type === 'header' ? 'Header name' : 'Name in the address'}
                </label>
                <input
                  id={`${id}-auth-name`}
                  className="input input-mono"
                  value={auth.name}
                  onChange={(e) => patch({ auth: { ...auth, name: e.target.value } })}
                />
              </div>
            )}
            {auth.type === 'header' && (
              <div className="field">
                <label className="field-label" htmlFor={`${id}-auth-prefix`}>
                  Word before the key (optional)
                </label>
                <input
                  id={`${id}-auth-prefix`}
                  className="input input-mono"
                  value={auth.prefix ?? ''}
                  onChange={(e) => {
                    const { type, key, name } = auth;
                    const prefix = e.target.value.trim();
                    patch({ auth: { type, key, name, ...(prefix ? { prefix } : {}) } });
                  }}
                />
                <span className="field-hint">
                  Such as <code>Token</code>, when the service asks for{' '}
                  <code>Token your-key</code>.
                </span>
              </div>
            )}
          </>
        )}
        <div className="field">
          <label className="check-row">
            <input
              type="checkbox"
              checked={request.invoice !== undefined}
              onChange={(e) => patch({ invoice: e.target.checked ? '' : undefined })}
            />
            <span>
              This is about an e-invoice
              <span className="field-hint">
                The file is read and checked first. Write <code>{'{{invoice.xml}}'}</code>{' '}
                where the e-invoice goes, or{' '}
                {SEND_VALUES.filter((name) => name !== 'xml').map((name, at) => (
                  <Fragment key={name}>
                    {at === 0 ? '' : ', '}
                    <code>{`{{invoice.${name}}}`}</code>
                  </Fragment>
                ))}
                .
              </span>
            </span>
          </label>
        </div>
        <PairsField
          label="Added to the address"
          add="Add a value"
          pairs={request.query ?? []}
          onChange={(list) => patch({ query: pairs(list) })}
        />
        <PairsField
          label="Headers"
          add="Add a header"
          pairs={request.headers ?? []}
          onChange={(list) => patch({ headers: pairs(list) })}
        />
      </Fold>
    </>
  );

  const no = noTry(request);
  return (
    <>
      {request.invoice !== undefined && (
        <InvoiceToSend
          workflow={workflow}
          nodeId={node.id}
          value={request.invoice}
          onChange={(invoice) => set({ ...request, invoice })}
        />
      )}
      {from !== undefined && !plain && (
        <ServiceForm
          key={`${node.id}\n${from.source}\n${from.action}`}
          workflow={workflow}
          nodeId={node.id}
          request={request}
          from={from}
          onChange={set}
          onFind={() => setFinding(true)}
          onPlain={() => setPlain(true)}
        >
          {(service) => (
            <>
              {keyField(`Key for ${from.service}`)}
              {auth !== undefined && host !== null && (
                <p className="field-hint service-key-help">
                  Your key goes to <strong>{host}</strong> and nowhere else.
                </p>
              )}
              {service?.keyHelp !== undefined && auth !== undefined && (
                <p className="field-hint service-key-help">{service.keyHelp}</p>
              )}
              {service?.signIn != null && (
                <button
                  type="button"
                  className="btn btn-ghost btn-inline"
                  onClick={() =>
                    patch({ auth: auth === undefined ? signInOf(service) : undefined })
                  }
                >
                  {auth === undefined ? 'Use a key' : 'Try without a key'}
                </button>
              )}
            </>
          )}
        </ServiceForm>
      )}
      {technical}
      {picker}
      <div className="field">
        <button
          type="button"
          className="btn"
          disabled={busy || wrong || no !== null}
          onClick={() => {
            void tryIt();
          }}
        >
          {busy ? 'Trying…' : 'Try it now'}
        </button>
        <span className="field-hint">
          {no ??
            (sending
              ? 'Sends it once for real and shows the answer.'
              : 'Reads it once and shows what later steps get.')}
        </span>
      </div>
      {error !== null && (
        <Notice inline variant="error">
          {error}
        </Notice>
      )}
      {answer !== null && (
        <div className="field">
          <span className="field-label">What later steps get</span>
          {answer.note !== null && <span className="field-hint">{answer.note}</span>}
          <pre className="step-sample" tabIndex={0}>
            {answer.text.trim() === '' ? 'The answer is empty.' : shortened(answer.text)}
          </pre>
          {answer.cut && (
            <span className="field-hint">
              The answer was too long, so its end is cut.
            </span>
          )}
        </div>
      )}
    </>
  );
}

const TESTS: { value: DataTest; label: string }[] = [
  { value: 'contains', label: 'contains' },
  { value: 'notContains', label: 'does not contain' },
  { value: 'is', label: 'is' },
  { value: 'isNot', label: 'is not' },
  { value: 'greater', label: 'is more than' },
  { value: 'less', label: 'is less than' },
  { value: 'atLeast', label: 'is at least' },
  { value: 'atMost', label: 'is at most' },
  { value: 'notEmpty', label: 'is filled in' },
  { value: 'empty', label: 'is empty' },
];
const TOTALS: { value: Total; label: string }[] = [
  { value: 'count', label: 'How many' },
  { value: 'sum', label: 'Sum' },
  { value: 'average', label: 'Average' },
  { value: 'smallest', label: 'Smallest' },
  { value: 'largest', label: 'Largest' },
];
const NEW_OPS: { label: string; op: DataOp }[] = [
  {
    label: 'Keep only items that match',
    op: { op: 'keep', test: 'contains', value: '' },
  },
  { label: 'Keep only new items since the last run', op: { op: 'new' } },
  { label: 'Sort', op: { op: 'sort' } },
  { label: 'Keep the first few', op: { op: 'first', count: 10 } },
  { label: 'Remove duplicates', op: { op: 'unique' } },
  { label: 'Keep only some fields', op: { op: 'fields', fields: [{ from: '' }] } },
  { label: 'Count or add up', op: { op: 'total', what: 'count' } },
  { label: 'Count the days to a date', op: { op: 'days', field: '', to: 'days' } },
  {
    label: 'Work out a number',
    op: { op: 'calc', to: 'amount', left: '', how: 'times', right: '' },
  },
  {
    label: 'Find the matching entry of another list',
    op: { op: 'match', with: '', pairs: [{ own: '', other: '' }] },
  },
  { label: 'Write a text for each item', op: { op: 'text', template: '' } },
  {
    label: 'Pick values out of a text',
    op: { op: 'pick', values: [{ name: '', from: { place: 'after', text: '' } }] },
  },
  { label: 'Take one part of the data', op: { op: 'take', path: '' } },
];
const OP_NAMES: Record<DataOp['op'], string> = {
  keep: 'Keep only items that match',
  new: 'Keep only new items',
  sort: 'Sort',
  first: 'Keep the first few',
  unique: 'Remove duplicates',
  fields: 'Keep only some fields',
  total: 'Count or add up',
  days: 'Count the days to a date',
  calc: 'Work out a number',
  match: 'Find the matching entry of another list',
  text: 'Write a text for each item',
  take: 'Take one part of the data',
  pick: 'Pick values out of a text',
  check: 'Check the facts in a text',
};
const READS: { value: ReadAs; label: string }[] = [
  { value: 'auto', label: 'As a list (one item for each line, or data)' },
  { value: 'csv', label: 'As a table, its first line names the fields' },
  { value: 'text', label: 'As one text' },
];
const WRITES: { value: WriteAs; label: string }[] = [
  { value: 'auto', label: 'As a list for the next step' },
  { value: 'table', label: 'As a table to read' },
  { value: 'lines', label: 'As text, one item for each line' },
  { value: 'csv', label: 'As a spreadsheet (CSV)' },
];

/** Only new items: how many it knows, and how to start again. */
function SeenItems({
  workflowId,
  nodeId,
}: {
  workflowId: string;
  nodeId: string;
}): React.JSX.Element | null {
  const [count, setCount] = useState<number | null>(null);
  useEffect(() => {
    let shown = true;
    void getBackend()
      .seenItems(workflowId, nodeId)
      .then((found) => {
        if (shown) setCount(found);
      })
      .catch(() => undefined);
    return () => {
      shown = false;
    };
  }, [workflowId, nodeId]);
  if (count === null) return null;
  return (
    <span className="field-hint">
      {count === 0
        ? 'It has seen nothing yet, so the first run keeps every item.'
        : `It has seen ${String(count)} ${count === 1 ? 'item' : 'items'}. `}
      {count > 0 && (
        <button
          type="button"
          className="btn btn-ghost btn-inline"
          onClick={() => {
            void confirmDialog({
              title: 'Count every item as new again?',
              message: 'The next run then keeps items that earlier runs already handled.',
              confirmLabel: 'Start again',
            }).then(async (ok) => {
              if (!ok) return;
              await getBackend().forgetItems(workflowId, nodeId);
              setCount(0);
            });
          }}
        >
          Start again
        </button>
      )}
    </span>
  );
}

export function ListStepEditor(props: EditorProps): React.JSX.Element {
  const vars = useSampleValues(props.workflow);
  return factCheckOf(props.node.config.data) === undefined ? (
    <ChangesEditor {...props} vars={vars} />
  ) : (
    <FactCheckEditor {...props} vars={vars} />
  );
}

function ChangesEditor({
  workflow,
  node,
  vars,
  onChange,
}: EditorProps & { vars: Record<string, string> }): React.JSX.Element {
  const id = useId();
  const change: DataChange = node.config.data ?? { source: '', changes: [] };
  const set = (patch: Partial<DataChange>): void => {
    onChange({ ...node.config, data: { ...change, ...patch } });
  };
  const sourceText = (template: string): string => {
    const name = /^\{\{([^{}]+)\}\}$/.exec(template.trim())?.[1]?.trim();
    return name === undefined ? template : (vars[name] ?? '');
  };
  /** A new source is read as a table when it is one; the choice stays visible. */
  const setSource = (source: string): void => {
    const byItself = change.read === 'csv' && looksLikeTable(sourceText(change.source));
    const text = sourceText(source);
    const next: DataChange = { source, changes: change.changes };
    if (change.write !== undefined) next.write = change.write;
    // What a person or an import chose stays.
    if (change.read !== undefined && (!byItself || text === '')) next.read = change.read;
    else if (looksLikeTable(text)) next.read = 'csv';
    onChange({ ...node.config, data: next });
  };
  const setOp = (index: number, op: DataOp): void => {
    set({ changes: change.changes.map((old, i) => (i === index ? op : old)) });
  };
  const values = valuesBefore(workflow, node.id, change.source);
  const picked = values.some(({ value }) => value === change.source.trim());
  const [typing, setTyping] = useState(false);
  const own = typing || (!picked && change.source.trim() !== '');
  const move = (index: number, by: number): void => {
    const list = [...change.changes];
    const [op] = list.splice(index, 1);
    if (op) list.splice(index + by, 0, op);
    set({ changes: list });
  };

  const language = languageOfResults(workflow.defaults, currentLanguage().language);
  const hasWords = useWordsOf(language ?? 'en');
  const spoken = nameOfLanguage(language ?? 'en');
  const problems = dataChangeProblems(change);
  let preview: Changed | null = null;
  let failed: string | null = null;
  if (change.source.trim() !== '' && problems.length === 0) {
    try {
      preview = runDataChange(change, vars, undefined, language);
    } catch (err) {
      failed = errorMessage(err);
    }
  }

  const fieldInput = (
    label: string,
    value: string,
    onText: (text: string) => void,
    known: string[],
    key: string,
    placeholder = 'The whole item',
  ): React.JSX.Element => (
    <>
      <input
        className="input"
        aria-label={label}
        list={`${id}-${key}`}
        placeholder={placeholder}
        value={value}
        onChange={(e) => onText(e.target.value)}
      />
      <datalist id={`${id}-${key}`}>
        {known.map((name) => (
          <option key={name} value={name} />
        ))}
      </datalist>
    </>
  );

  /** `field` left out when empty, as the core stores it. */
  const withField = <T extends { field?: string }>(op: T, field: string): T => {
    const next: T & { field?: string } = { ...op };
    if (field === '') delete next.field;
    else next.field = field;
    return next;
  };

  const settings = (op: DataOp, index: number): React.JSX.Element | null => {
    const known = dataFields(
      { ...change, changes: change.changes.slice(0, index) },
      vars,
    );
    const key = String(index);
    switch (op.op) {
      case 'keep':
        return (
          <div className="step-row">
            {fieldInput(
              'Field',
              op.field ?? '',
              (f) => setOp(index, withField(op, f)),
              known,
              key,
            )}
            <select
              className="input"
              aria-label="Test"
              value={op.test}
              onChange={(e) => {
                const test = TESTS.find((t) => t.value === e.target.value)?.value ?? 'is';
                const next: DataOp = { ...op, test };
                if (!needsValue(test)) delete next.value;
                if (test !== 'is' && test !== 'isNot') delete next.exact;
                setOp(index, next);
              }}
            >
              {TESTS.map((t) => (
                <option key={t.value} value={t.value}>
                  {t.label}
                </option>
              ))}
            </select>
            {needsValue(op.test) && (
              <input
                className="input"
                aria-label="Compare with"
                placeholder="Value"
                value={op.value ?? ''}
                onChange={(e) => setOp(index, { ...op, value: e.target.value })}
              />
            )}
            {op.exact === true && (
              <p className="field-hint">It compares every sign, so 007 is not 7.</p>
            )}
          </div>
        );
      case 'sort':
        return (
          <div className="step-row">
            {fieldInput(
              'Sort by',
              op.field ?? '',
              (f) => setOp(index, withField(op, f)),
              known,
              key,
            )}
            <select
              className="input"
              aria-label="Order"
              value={op.descending === true ? 'down' : 'up'}
              onChange={(e) => {
                const next: DataOp = { ...op, descending: true };
                if (e.target.value !== 'down') delete next.descending;
                setOp(index, next);
              }}
            >
              <option value="up">Smallest, oldest or A first</option>
              <option value="down">Largest, newest or Z first</option>
            </select>
          </div>
        );
      case 'first':
        return (
          <input
            className="input"
            type="number"
            min={1}
            aria-label="How many items to keep"
            value={op.count === 0 ? '' : op.count}
            onChange={(e) => {
              const count = Number(e.target.value);
              if (Number.isSafeInteger(count) && count >= 0)
                setOp(index, { ...op, count });
            }}
          />
        );
      case 'unique':
      case 'new':
        return (
          <>
            {fieldInput(
              op.op === 'new' ? 'Recognise an item by' : 'Same when this is the same',
              op.field ?? '',
              (f) => setOp(index, withField(op, f)),
              known,
              key,
            )}
            {op.op === 'new' && <SeenItems workflowId={workflow.id} nodeId={node.id} />}
          </>
        );
      case 'fields':
        return (
          <>
            {op.fields.map((pick, i) => (
              <div className="step-row" key={i}>
                {fieldInput(
                  `Field ${String(i + 1)}`,
                  pick.from,
                  (from) =>
                    setOp(index, {
                      ...op,
                      fields: op.fields.map((f, n) => (n === i ? { ...f, from } : f)),
                    }),
                  known,
                  `${key}-${String(i)}`,
                  'Field',
                )}
                <input
                  className="input"
                  aria-label={`New name of field ${String(i + 1)}`}
                  placeholder="New name (optional)"
                  value={pick.to ?? ''}
                  onChange={(e) => {
                    const next: FieldPick =
                      e.target.value === ''
                        ? { from: pick.from }
                        : { from: pick.from, to: e.target.value };
                    setOp(index, {
                      ...op,
                      fields: op.fields.map((f, n) => (n === i ? next : f)),
                    });
                  }}
                />
                {op.fields.length > 1 && (
                  <button
                    type="button"
                    className="btn btn-ghost"
                    aria-label={`Remove field ${String(i + 1)}`}
                    onClick={() =>
                      setOp(index, { ...op, fields: op.fields.filter((_, n) => n !== i) })
                    }
                  >
                    Remove
                  </button>
                )}
              </div>
            ))}
            <button
              type="button"
              className="btn btn-inline"
              onClick={() =>
                setOp(index, { ...op, fields: [...op.fields, { from: '' }] })
              }
            >
              Add a field
            </button>
          </>
        );
      case 'total':
        return (
          <div className="step-row">
            <select
              className="input"
              aria-label="What to work out"
              value={op.what}
              onChange={(e) => {
                const what =
                  TOTALS.find((t) => t.value === e.target.value)?.value ?? 'count';
                const next = what === 'count' ? withField({ ...op, what }, '') : op;
                const total = { ...next, what };
                // Only a sum is money.
                if (what !== 'sum') delete total.places;
                setOp(index, total);
              }}
            >
              {TOTALS.map((t) => (
                <option key={t.value} value={t.value}>
                  {t.label}
                </option>
              ))}
            </select>
            {op.what !== 'count' &&
              fieldInput(
                'Of the field',
                op.field ?? '',
                (f) => setOp(index, withField(op, f)),
                known,
                key,
                'Field with numbers',
              )}
            {fieldInput(
              'For each',
              op.by ?? '',
              (by) => {
                const next: DataOp = { ...op, by };
                if (by === '') delete next.by;
                setOp(index, next);
              },
              known,
              `${key}-by`,
              'For each… (optional)',
            )}
            {op.what === 'sum' && (
              <label className="check-row">
                <input
                  type="checkbox"
                  checked={op.places !== undefined}
                  onChange={(e) => {
                    const next = { ...op, places: 2 };
                    if (e.target.checked) setOp(index, next);
                    else {
                      const plain: DataOp = { ...next };
                      delete plain.places;
                      setOp(index, plain);
                    }
                  }}
                />
                It is money, with two decimals
              </label>
            )}
          </div>
        );
      case 'text':
        return (
          <>
            <textarea
              className="textarea"
              rows={3}
              aria-label="Text for each item"
              value={op.template}
              onChange={(e) => setOp(index, { ...op, template: e.target.value })}
            />
            <input
              className="input"
              aria-label="What to write when there is no item"
              placeholder="When there is no item, write… (optional)"
              dir="auto"
              value={op.empty ?? ''}
              onChange={(e) => {
                const next: DataOp = { ...op, empty: e.target.value };
                if (e.target.value === '') delete next.empty;
                setOp(index, next);
              }}
            />
            <span className="field-hint">
              {known.length === 0 ? (
                <>
                  <code>{'{{item}}'}</code> stands for the item.
                </>
              ) : (
                <>
                  Add a field:{' '}
                  {known.slice(0, 12).map((name) => (
                    <button
                      key={name}
                      type="button"
                      className="btn btn-ghost btn-inline"
                      onClick={() =>
                        setOp(index, {
                          ...op,
                          template: `${op.template}{{item.${name}}}`,
                        })
                      }
                    >
                      {name}
                    </button>
                  ))}
                </>
              )}
            </span>
            {(workflow.defaults?.language ?? op.local) !== undefined && (
              <LocalFields op={op} onChange={(next) => setOp(index, next)} />
            )}
          </>
        );
      case 'days':
        return (
          <DaysFields op={op} known={known} onChange={(next) => setOp(index, next)} />
        );
      case 'calc':
        return (
          <CalcFields op={op} known={known} onChange={(next) => setOp(index, next)} />
        );
      case 'match':
        return (
          <MatchFields
            op={op}
            known={known}
            others={dataFields(
              { source: op.with, read: op.read ?? 'auto', changes: [] },
              vars,
            )}
            lists={values}
            onChange={(next) => setOp(index, next)}
          />
        );
      case 'take':
        return fieldInput(
          'Part to take',
          op.path,
          (path) => setOp(index, { ...op, path }),
          known,
          key,
          'items',
        );
      case 'pick':
        return (
          <PickEditor
            op={op}
            onChange={(picks) => setOp(index, { op: 'pick', ...picks })}
          />
        );
      // It has an editor of its own.
      case 'check':
        return null;
    }
  };

  return (
    <>
      <div className="field">
        <label className="field-label" htmlFor={`${id}-source`}>
          Which list or text
        </label>
        <select
          id={`${id}-source`}
          className="input"
          value={own ? 'own' : change.source.trim()}
          onChange={(e) => {
            setTyping(e.target.value === 'own');
            if (e.target.value !== 'own') setSource(e.target.value);
          }}
        >
          <option value="">Choose a result or input</option>
          {values.map(({ value, label }) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
          <option value="own">Write or paste it here</option>
        </select>
        {own && (
          <textarea
            className="textarea"
            rows={4}
            aria-label="The list"
            placeholder={'One item for each line, a table from a spreadsheet, or JSON'}
            value={change.source}
            onChange={(e) => setSource(e.target.value)}
          />
        )}
      </div>

      {change.source.trim() !== '' && (
        <div className="field">
          <label className="field-label" htmlFor={`${id}-read`}>
            How to read it
          </label>
          <select
            id={`${id}-read`}
            className="input"
            value={change.read ?? 'auto'}
            onChange={(e) => {
              const read = e.target.value as ReadAs;
              onChange({
                ...node.config,
                data: {
                  source: change.source,
                  changes: change.changes,
                  ...(read === 'auto' ? {} : { read }),
                  ...(change.write === undefined ? {} : { write: change.write }),
                },
              });
            }}
          >
            {READS.map((r) => (
              <option key={r.value} value={r.value}>
                {r.label}
              </option>
            ))}
            {/* Set by a draft or an import. */}
            {change.read === 'json' && <option value="json">As data (JSON)</option>}
            {change.read === 'lines' && <option value="lines">As lines of text</option>}
          </select>
        </div>
      )}

      <div className="field">
        <span className="field-label">What to do with it, from top to bottom</span>
        {change.changes.length > 0 && (
          <ol className="list-changes">
            {change.changes.map((op, index) => (
              <li key={index}>
                <div className="list-change-head">
                  <strong>{OP_NAMES[op.op]}</strong>
                  {index > 0 && (
                    <button
                      type="button"
                      className="btn btn-ghost btn-inline"
                      aria-label={`Move up: ${OP_NAMES[op.op]}`}
                      onClick={() => move(index, -1)}
                    >
                      ↑
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-ghost btn-inline"
                    aria-label={`Remove: ${OP_NAMES[op.op]}`}
                    onClick={() =>
                      set({ changes: change.changes.filter((_, i) => i !== index) })
                    }
                  >
                    Remove
                  </button>
                </div>
                {settings(op, index)}
              </li>
            ))}
          </ol>
        )}
        <select
          className="input"
          aria-label="Add a change"
          value=""
          onChange={(e) => {
            const found = NEW_OPS[Number(e.target.value)];
            if (e.target.value === '' || !found) return;
            const changes = [...change.changes, structuredClone(found.op)];
            // Values are mostly picked out of one text, such as a mail.
            const oneText =
              found.op.op === 'pick' &&
              changes.length === 1 &&
              change.read === undefined &&
              !/^\s*[[{]/.test(sourceText(change.source));
            set({ changes, ...(oneText && { read: 'text' as const }) });
          }}
        >
          <option value="">Add a change…</option>
          {NEW_OPS.map(({ label, op }, index) => (
            <option
              key={op.op}
              value={index}
              disabled={op.op === 'new' && change.changes.some((c) => c.op === 'new')}
            >
              {label}
            </option>
          ))}
        </select>
      </div>

      <div className="field">
        <label className="field-label" htmlFor={`${id}-write`}>
          How to write the result
        </label>
        <select
          id={`${id}-write`}
          className="input"
          value={change.write ?? 'auto'}
          onChange={(e) => {
            const write = WRITES.find((w) => w.value === e.target.value)?.value ?? 'auto';
            const { source, changes, read } = change;
            onChange({
              ...node.config,
              data: {
                source,
                changes,
                ...(read === undefined ? {} : { read }),
                ...(write === 'auto' ? {} : { write }),
              },
            });
          }}
        >
          {WRITES.map((w) => (
            <option key={w.value} value={w.value}>
              {w.label}
            </option>
          ))}
        </select>
      </div>

      <div className="field" aria-live="polite">
        <span className="field-label">Preview</span>
        {preview !== null ? (
          <>
            <span className="field-hint">
              {preview.itemsIn !== null &&
                preview.itemsOut !== null &&
                `${String(preview.itemsIn)} in, ${String(preview.itemsOut)} out. `}
              {change.changes.some((op) => op.op === 'new') &&
                'Every item counts as new here. A run leaves out those it had before. '}
              {!hasWords &&
                `The words of Orchevia are in English here. A run writes them in ${spoken}. `}
              Nothing is saved here.
            </span>
            <pre className="step-sample" tabIndex={0}>
              {preview.text.trim() === '' ? 'Nothing is left.' : shortened(preview.text)}
            </pre>
          </>
        ) : (
          <span className="field-hint">
            {failed !== null
              ? /variable/i.test(failed)
                ? 'Run the workflow once, or press “Try it now” in the web step, to see the result here.'
                : failed
              : change.source.trim() === ''
                ? 'Choose a list to see the result here.'
                : (problems[0] ?? '')}
          </span>
        )}
      </div>
    </>
  );
}

export function WaitStepEditor({ node, onChange }: EditorProps): React.JSX.Element {
  return (
    <DurationField
      label="How long"
      secs={node.config.waitSecs}
      max={43_200}
      onChange={(secs) => onChange({ ...node.config, waitSecs: secs ?? 0 })}
      hint="Up to 12 hours. The computer must stay on. To start at a certain time or day, use Automations."
    />
  );
}

export function MessageStepEditor({
  workflow,
  node,
  onChange,
}: EditorProps): React.JSX.Element {
  const id = useId();
  const { config } = node;
  const text = config.message ?? '';
  const set = (key: 'message' | 'subject' | 'sendTo', value: string): void => {
    const next: NodeConfig = { ...config, [key]: value };
    if (next.subject === '') delete next.subject;
    if (next.sendTo === '') delete next.sendTo;
    onChange(next);
  };
  const { draft } = config;
  return (
    <>
      <div className="field">
        <label className="field-label" htmlFor={`${id}-does`}>
          What it does
        </label>
        <select
          id={`${id}-does`}
          className="input"
          value={draft === undefined ? 'send' : 'draft'}
          onChange={(e) => {
            const next: NodeConfig = { ...config };
            delete next.draft;
            if (e.target.value === 'draft') {
              // A reply has the title and the people of its mail.
              delete next.subject;
              delete next.sendTo;
              next.draft = { account: DRAFT_ACCOUNT, replyTo: DRAFT_MAIL };
            }
            onChange(next);
          }}
        >
          <option value="send">Send me or my team a message</option>
          <option value="draft">Prepare a reply draft in Outlook</option>
        </select>
      </div>
      {draft === undefined ? (
        <>
          <SendTo
            id={`${id}-to`}
            label="Send it to"
            value={messageTarget(config)}
            onChange={(to) => set('sendTo', to)}
          />
          <div className="field">
            <label className="field-label" htmlFor={`${id}-subject`}>
              Title (optional)
            </label>
            <input
              id={`${id}-subject`}
              className="input"
              value={config.subject ?? ''}
              placeholder={workflow.name}
              onChange={(e) => set('subject', e.target.value)}
            />
          </div>
        </>
      ) : (
        <ReplyDraftFields
          workflow={workflow}
          nodeId={node.id}
          draft={draft}
          onChange={(next) => onChange({ ...config, draft: next })}
        />
      )}
      <div className="field">
        <label className="field-label" htmlFor={`${id}-text`}>
          {draft === undefined ? 'Message' : 'Reply'}
        </label>
        <ValueText
          workflow={workflow}
          nodeId={node.id}
          id={`${id}-text`}
          rows={6}
          value={text}
          onChange={(message) => set('message', message)}
        />
        <InsertValue
          workflow={workflow}
          nodeId={node.id}
          text={text}
          onPick={(value) =>
            set(
              'message',
              text === '' || /\s$/.test(text) ? text + value : `${text} ${value}`,
            )
          }
        />
      </div>
    </>
  );
}
