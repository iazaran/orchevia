// "What should happen next?": a new step by its outcome (v1.2.0).
import { useId, useMemo, useState } from 'react';
import {
  placeOnEdge,
  resultBefore,
  stepPlaces,
  usualPlace,
  type NewStep,
  type StepPlace,
} from '../lib/add-step';
import { appStep, choiceTitle, findAppChoices, type AppChoice } from '../lib/app-choices';
import { KIND_ICONS } from '../lib/node-icons';
import { placeInGap, type PlanGap } from '../lib/plan';
import { newRequest } from '../lib/services';
import {
  CHOICE_GROUPS,
  findChoices,
  invoiceBefore,
  materialAt,
  ownWords,
  stepOf,
  type StepChoice,
} from '../lib/step-choices';
import { NODE_KIND_META, stepMeta, type Workflow } from '../lib/workflow';
import { useSimple } from '../lib/ui-mode';
import { AppPicker, NoReadyAction } from './AppPicker';
import { BrandIcon } from './BrandIcon';
import { Modal } from './Modal';
import { ServicePicker } from './ServicePicker';
import { useAppConnections } from './useAppConnections';
import './StepPicker.css';

/** How many actions of apps the search shows at first. */
const FEW = 6;

/** What the picker opens for: a step, a connection, or neither. */
export interface StepPickerStart {
  nodeId?: string | null;
  edgeId?: string | null;
  /** A place between two lines of the plan. */
  gap?: PlanGap;
}

function Sign({ kind }: { kind: StepChoice['kind'] }): React.JSX.Element {
  return (
    <span
      className="node-kind-icon"
      aria-hidden="true"
      style={{ ['--node-accent' as string]: NODE_KIND_META[kind].accent }}
    >
      {KIND_ICONS[kind]}
    </span>
  );
}

export function StepPicker({
  workflow,
  start,
  profileId,
  onAdd,
  onClose,
}: {
  workflow: Workflow;
  start: StepPickerStart;
  /** The AI agent that a new AI step gets. */
  profileId: string | null;
  onAdd: (step: NewStep, place: StepPlace | null) => void;
  onClose: () => void;
}): React.JSX.Element {
  const id = useId();
  const [query, setQuery] = useState('');
  const [view, setView] = useState<'all' | 'words' | 'service' | 'apps'>('all');
  const [only, setOnly] = useState<'reads' | 'changes'>('reads');
  const [allApps, setAllApps] = useState(false);
  const simple = useSimple();
  const [allSteps, setAllSteps] = useState(false);
  const { connections } = useAppConnections();
  const [wish, setWish] = useState('');
  const [service, setService] = useState<StepChoice | null>(null);
  const [searched, setSearched] = useState('');
  const { after, failed, usual } = useMemo(() => {
    const places = stepPlaces(workflow);
    const edge = start.gap
      ? placeInGap(workflow, start.gap, places)
      : start.edgeId
        ? placeOnEdge(workflow, start.edgeId)
        : null;
    const next = places.filter((place) => !place.id.endsWith(':failure'));
    return {
      after: edge === null || places.includes(edge) ? next : [edge, ...next],
      failed: places.filter((place) => place.id.endsWith(':failure')),
      usual: edge ?? usualPlace(workflow, places, start.nodeId ?? null),
    };
  }, [workflow, start]);
  const [placeId, setPlaceId] = useState(usual?.id ?? '');
  const place = [...after, ...failed].find((item) => item.id === placeId) ?? null;
  const material = materialAt(workflow, place);
  const source = resultBefore(workflow, place);
  const sourceName =
    source === null ? null : source.label?.trim() || stepMeta(source).label;

  const developers = !simple || allSteps;
  const headingFor = ({ id: group, title }: (typeof CHOICE_GROUPS)[number]): string =>
    group === 'tools' && !developers ? 'Other steps' : title;
  const typed = query.trim();
  const usualSteps = findChoices(query);
  const inApps = findAppChoices(query, connections ?? []);
  // “draft invoice odoo” fits an action of an app better than any other step.
  const best = Math.max(usualSteps.found, inApps.found);
  const choices = usualSteps.found === best ? usualSteps.choices : [];
  const isNamed = inApps.named.length > 0;
  // “new” or “search” alone is in every app, so it asks for none of them.
  const appChoices =
    typed === '' ? [] : inApps.choices.filter(({ weak }) => isNamed || weak !== true);
  const isReady = inApps.known && appChoices.length > 0;
  // An app that is named, a whole title, or a question that only an app answers.
  const appsFirst = isNamed || inApps.exact || (isReady && !usualSteps.known);
  // Another product: the service with this name comes before anything else.
  const [other] = isNamed ? [] : inApps.others;
  const shownApps =
    allApps || appChoices.length <= FEW + 1 ? appChoices : appChoices.slice(0, FEW);
  const known = usualSteps.known || isReady;
  const addApp = (choice: AppChoice): void =>
    onAdd(appStep(choice, connections ?? []), place);
  const pick = (choice: StepChoice): void => {
    if (choice.apps !== undefined) {
      setOnly(choice.apps);
      setView('apps');
    } else if (choice.service !== undefined) {
      setSearched(choice.service);
      setService(choice);
      setView('service');
    } else if (choice.asks) setView('words');
    else onAdd(stepOf(choice, material, profileId), place);
  };
  const sayIt = (text: string): void => onAdd(ownWords(text, material, profileId), place);

  if (view === 'service')
    return (
      <ServicePicker
        initialQuery={searched}
        onClose={() => setView('all')}
        onPick={(form) =>
          onAdd(
            {
              kind: 'http',
              label: form.action.name || service?.label || 'Ask an online service',
              config: {
                http: newRequest(form, {
                  url: '',
                  // Only a service that sends an e-invoice takes it.
                  invoice: invoiceBefore(workflow, place),
                }),
              },
            },
            place,
          )
        }
      />
    );

  if (view === 'apps')
    return (
      <AppPicker
        connections={connections ?? []}
        only={only}
        onClose={() => setView('all')}
        onPick={addApp}
      />
    );

  const tile = (choice: StepChoice): React.JSX.Element => (
    <li key={choice.id}>
      <button type="button" className="step-choice" onClick={() => pick(choice)}>
        <Sign kind={choice.kind} />
        <span>
          <strong>{choice.title}</strong>
          <span>{choice.help}</span>
        </span>
      </button>
    </li>
  );
  const appTile = (choice: AppChoice): React.JSX.Element => (
    <li key={choice.id}>
      <button type="button" className="step-choice" onClick={() => addApp(choice)}>
        <BrandIcon kind="mcp" id={choice.app.id} name={choice.app.name} size={26} />
        <span>
          <strong>{choiceTitle(choice)}</strong>
          <span>{choice.deed.help}</span>
        </span>
      </button>
    </li>
  );
  const appTiles = (
    <>
      {shownApps.map(appTile)}
      {shownApps.length < appChoices.length && (
        <li key="more">
          <button type="button" className="step-choice" onClick={() => setAllApps(true)}>
            <Sign kind="http" />
            <span>
              <strong>
                Show {appChoices.length - shownApps.length} more in business apps
              </strong>
              <span>Odoo, Excel, Stripe and others.</span>
            </span>
          </button>
        </li>
      )}
    </>
  );
  const serviceTile = (name: string): React.JSX.Element => (
    <li key="service">
      <button
        type="button"
        className="step-choice"
        onClick={() => {
          setSearched(name);
          setService(null);
          setView('service');
        }}
      >
        <Sign kind="http" />
        <span>
          <strong>Look for a service called “{name}”</strong>
          <span>Among thousands of online services.</span>
        </span>
      </button>
    </li>
  );
  const own = typed !== '' && (
    <li key="own">
      <button type="button" className="step-choice" onClick={() => sayIt(typed)}>
        <Sign kind="agent" />
        <span>
          <strong>Let AI do this: “{typed}”</strong>
          <span>Adds an AI step with your words. You can change them afterwards.</span>
        </span>
      </button>
    </li>
  );

  return (
    <Modal
      label="Add a step"
      onClose={onClose}
      closeLabel="Close"
      maxWidth={860}
      className="step-picker"
    >
      <h3 className="modal-title">
        {view === 'words' ? 'What should the AI do?' : 'What should happen next?'}
      </h3>
      {view === 'all' && (
        <form
          className="step-picker-bar"
          onSubmit={(event) => {
            event.preventDefault();
            if (typed === '') return;
            const [first] = choices;
            const [inApp] = appChoices;
            if (known && inApp !== undefined && (appsFirst || first === undefined))
              addApp(inApp);
            else if (known && first !== undefined) pick(first);
            else sayIt(typed);
          }}
        >
          <label className="sr-only" htmlFor={`${id}-what`}>
            What should happen?
          </label>
          <input
            id={`${id}-what`}
            className="input"
            type="search"
            autoFocus
            placeholder="Send an email, translate, save as a file… or say it in your own words"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setAllApps(false);
            }}
          />
          <label htmlFor={`${id}-where`}>Where?</label>
          <select
            id={`${id}-where`}
            className="input"
            value={placeId}
            onChange={(event) => setPlaceId(event.target.value)}
          >
            <optgroup label="In the normal way">
              {after.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.text}
                </option>
              ))}
            </optgroup>
            {failed.length > 0 && (
              <optgroup label="When something goes wrong">
                {failed.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.text}
                  </option>
                ))}
              </optgroup>
            )}
            <option value="">On its own, I connect it later</option>
          </select>
        </form>
      )}
      {view === 'words' ? (
        <>
          <div className="modal-body">
            <label className="field-label" htmlFor={`${id}-wish`}>
              Say it as you would to a colleague
            </label>
            <textarea
              id={`${id}-wish`}
              className="textarea"
              rows={5}
              autoFocus
              placeholder="Compare this with last week and tell me what changed. Write it for my customers."
              value={wish}
              onChange={(event) => setWish(event.target.value)}
            />
            <p className="field-hint">
              {sourceName !== null
                ? `It gets the result of “${sourceName}” by itself.`
                : material.text !== ''
                  ? 'It gets what the workflow is started with by itself.'
                  : 'Nothing comes before this step, so say everything it needs to know.'}
            </p>
          </div>
          <div className="modal-footer">
            <button type="button" className="btn" onClick={() => setView('all')}>
              Back
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={wish.trim() === ''}
              onClick={() => sayIt(wish)}
            >
              Add this step
            </button>
          </div>
        </>
      ) : (
        <div className="modal-body">
          {typed === '' ? (
            CHOICE_GROUPS.map((group) => (
              <section
                key={group.id}
                aria-label={headingFor(group)}
                className="step-group"
              >
                <h4 className="field-label">{headingFor(group)}</h4>
                <ul className="step-choices">
                  {choices
                    .filter(
                      (choice) =>
                        choice.group === group.id &&
                        (choice.technical !== true || developers),
                    )
                    .map(tile)}
                  {group.id === 'tools' && !developers && (
                    <li>
                      <button
                        type="button"
                        className="step-choice"
                        onClick={() => setAllSteps(true)}
                      >
                        <Sign kind="command" />
                        <span>
                          <strong>Show the steps for developers</strong>
                          <span>Programs, Git, GitHub, tickets and apps of your AI.</span>
                        </span>
                      </button>
                    </li>
                  )}
                </ul>
              </section>
            ))
          ) : (
            <ul className="step-choices" aria-label="Steps that fit">
              {other !== undefined && (
                <>
                  <li key="none" className="step-choices-note">
                    <NoReadyAction others={inApps.others} />
                  </li>
                  {serviceTile(other.name)}
                </>
              )}
              {!known && own}
              {appsFirst && appTiles}
              {choices.map(tile)}
              {!appsFirst && appTiles}
              {known && own}
              {other === undefined &&
                typed.split(/\s+/).length <= 3 &&
                serviceTile(typed)}
            </ul>
          )}
        </div>
      )}
    </Modal>
  );
}
