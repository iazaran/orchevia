import { useEffect, useMemo, useState } from 'react';
import { useAppStore } from '../store';
import { AttemptEstimate } from './AttemptEstimate';
import { getBackend } from '../lib/backend';
import { errorMessage } from '../lib/errors';
import { andList, t } from '../lib/language';
import type { GenerationPreview } from '../lib/generation';
import { reviewDraft, type DraftReview, type ResourceState } from '../lib/draft-review';

const STATUS = {
  found: 'it is there',
  missing: 'it is missing',
  unverified: 'not checked',
  checking: 'Checking…',
} as const;

type Need = Omit<DraftReview['resources'][number], 'step'> & { steps: string[] };

/** One line for a program or a file, however many steps need it. */
function needsOf({ resources }: DraftReview): Need[] {
  const needs = new Map<string, Need>();
  for (const { step, ...item } of resources) {
    const key = JSON.stringify([item.kind, item.name, item.directory]);
    const known = needs.get(key);
    if (known === undefined) needs.set(key, { ...item, steps: [step] });
    else {
      if (!known.steps.includes(step)) known.steps.push(step);
      known.inferred &&= item.inferred;
    }
  }
  return [...needs.values()];
}

function whoNeeds(item: Need): string {
  const [step = '', ...others] = item.steps;
  if (!others.length)
    return item.kind === 'folder'
      ? `${step} needs the folder ${item.name}`
      : item.kind === 'file'
        ? `${step} needs the file ${item.name}`
        : `${step} needs ${item.name}`;
  const all = andList(item.steps.map((one) => `“${one}”`));
  return item.kind === 'folder'
    ? t('{0} need the folder {1}', [all, item.name])
    : item.kind === 'file'
      ? t('{0} need the file {1}', [all, item.name])
      : t('{0} need {1}', [all, item.name]);
}

export function DraftChecks({
  preview,
  repoDir,
}: {
  preview: GenerationPreview;
  repoDir: string;
}): React.JSX.Element {
  const profiles = useAppStore((s) => s.profiles);
  const checkedExecutables = useAppStore((s) => s.checkedExecutables);
  const servers = useAppStore((s) => s.mcpServers);
  const tools = useAppStore((s) => s.tools);
  const permissions = useAppStore((s) => s.agentPermissionDefault);
  const abilities = useAppStore((s) => s.agentAbilities);
  const workflows = useAppStore((s) => s.workflows);
  const forAll = useAppStore((s) => s.privacy.forAll);
  const review = useMemo(
    () =>
      reviewDraft(
        preview,
        profiles,
        tools,
        servers,
        permissions,
        abilities,
        checkedExecutables,
        (id) => workflows.find((w) => w.id === id)?.definition,
        forAll,
      ),
    [
      preview,
      profiles,
      tools,
      servers,
      permissions,
      abilities,
      checkedExecutables,
      workflows,
      forAll,
    ],
  );
  const needs = useMemo(() => needsOf(review), [review]);
  const [result, setResult] = useState<{
    review: DraftReview;
    repoDir: string;
    states: ResourceState[];
    error?: string;
  }>();
  useEffect(() => {
    if (!needs.length) return;
    let active = true;
    void getBackend()
      .checkDraftResources(
        repoDir,
        needs.map(({ name, kind, directory }) => ({
          name,
          kind,
          ...(directory ? { directory } : {}),
        })),
      )
      .then((states) => {
        if (active) setResult({ review, repoDir, states });
      })
      .catch((error: unknown) => {
        if (active)
          setResult({ review, repoDir, states: [], error: errorMessage(error) });
      });
    return () => {
      active = false;
    };
  }, [review, needs, repoDir]);
  const current = result?.review === review && result.repoDir === repoDir ? result : null;
  const pending = needs.length > 0 && !current;
  const risks = [...review.risks];
  if (current?.error) risks.push(current.error);
  const requirements = needs.map((item, index) => {
    const status = current?.states[index] ?? (pending ? 'checking' : 'unverified');
    const oldExport = item.kind === 'file' && /export|backup|snapshot/i.test(item.name);
    const message = [
      whoNeeds(item),
      STATUS[status],
      ...(oldExport ? ['it may be an old copy'] : []),
      ...(item.inferred ? ['found in the text of the step'] : []),
    ].join(' · ');
    if (!pending && (status !== 'found' || oldExport)) risks.push(message);
    return message;
  });
  if (!pending && review.publishes.length && risks.length)
    risks.push(
      `Look at these points first, because it sends or changes something at ${andList(review.publishes)}.`,
    );
  return (
    <section
      className="preview-section draft-checks"
      aria-label="Before it starts by itself"
    >
      <AttemptEstimate workflow={preview.workflow} />
      {/* A first draft that works is no warning: these points count later. */}
      <details className="preview-details">
        <summary>
          <span role="status">
            {pending
              ? 'Looking at what it needs…'
              : risks.length === 0
                ? 'Nothing stands in the way of a start by itself'
                : risks.length === 1
                  ? 'Before it starts by itself: 1 point to look at'
                  : `Before it starts by itself: ${String(risks.length)} points to look at`}
          </span>
        </summary>
        <p className="field-hint">
          Nothing ran for this. The examples below use made-up answers, and nobody looked
          into the files.
        </p>
        {risks.length > 0 && (
          <ul className="preview-checklist draft-warning">
            {risks.map((r, i) => (
              <li key={i}>{r}</li>
            ))}
          </ul>
        )}
      </details>
      {review.routes.length > 0 && (
        <details className="preview-details">
          <summary>Examples of what can happen</summary>
          <ul className="preview-checklist example-routes">
            {review.routes.map((route) => (
              <li key={route.kind}>
                <strong>{route.when}.</strong> {route.outcome}
                {route.published.length > 0 &&
                  ` It sends or changes something at ${andList(route.published)}.`}
                {route.mayPublish.length > 0 &&
                  ` It may still send something at ${andList(route.mayPublish)}.`}
                <br />
                {route.steps
                  .map((s) => (s.times > 1 ? `${s.label} ×${String(s.times)}` : s.label))
                  .join(' → ')}
              </li>
            ))}
          </ul>
        </details>
      )}
      <details className="preview-details">
        <summary>Files, programs and what happens when a step fails</summary>
        {!requirements.length && !review.details.length && (
          <p>It needs no files or programs.</p>
        )}
        <ul className="preview-checklist">
          {[...requirements, ...review.details].map((r, i) => (
            <li key={i}>{r}</li>
          ))}
        </ul>
      </details>
    </section>
  );
}
