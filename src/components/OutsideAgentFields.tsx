// The part of an AI that is an agent of another system: where it is, what it
// says about itself, and whether it may change things there (v1.2.0).
import { useEffect, useId, useRef, useState } from 'react';
import {
  connectionHost,
  type AgentCard,
  type AiConnection,
  type AiModel,
  type AiService,
} from '../lib/ai-services';
import { getBackend } from '../lib/backend';
import { errorMessage } from '../lib/errors';
import { KeyPicker } from './KeyPicker';
import { Notice } from './Notice';
import { Segmented } from './Segmented';
import './OutsideAgentFields.css';

interface Place {
  example: string;
  hint: string;
  keyHint?: string;
}

const PLACES: Partial<Record<string, Place>> = {
  a2a: {
    example: 'https://agents.example.com',
    hint: 'The site of the agent. Orchevia looks there for its card, which says who it is.',
  },
  dify: {
    example: 'https://api.dify.ai/v1',
    hint: 'The address of the API of your Dify app. The app has its own key.',
  },
  'n8n-agent': {
    example: 'https://n8n.example.com/webhook/…/chat',
    hint: 'The chat address that the Chat Trigger of your n8n workflow shows.',
    keyHint:
      'Does the chat ask for a name and a password? Save both as one key, with a colon between them.',
  },
  flowise: {
    example: 'https://flowise.example.com/api/v1/prediction/…',
    hint: 'The address of your flow. It has /api/v1/prediction/ in it.',
  },
  langflow: {
    example: 'https://langflow.example.com/api/v1/run/…',
    hint: 'The address of your flow, from its API access. It has /api/v1/run/ in it.',
  },
};

const WAYS = [
  { value: 'acts', label: 'It can change things' },
  { value: 'answers', label: 'It only answers' },
] as const;

function CardOf({
  card,
  hasKey,
}: {
  card: AgentCard;
  hasKey: boolean;
}): React.JSX.Element {
  return (
    <div className="outside-agent-card" role="status">
      <strong dir="auto" translate="no">
        {card.name}
      </strong>
      {card.provider !== '' && (
        <span className="field-hint" dir="auto">
          {card.provider}
        </span>
      )}
      {card.about !== '' && <p dir="auto">{card.about}</p>}
      {card.skills.length > 0 && (
        <ul className="chip-list" aria-label="What it says it can do">
          {card.skills.map((skill, at) => (
            <li className="tool-chip" dir="auto" key={`${String(at)} ${skill}`}>
              {skill}
            </li>
          ))}
        </ul>
      )}
      {card.signIn === 'key' && !hasKey && (
        <Notice inline variant="warn">
          It wants a key. Choose one above.
        </Notice>
      )}
      {card.signIn === 'other' && (
        <Notice inline variant="warn">
          It wants a way to sign in that Orchevia does not have yet, so it may turn your
          tasks down.
        </Notice>
      )}
    </div>
  );
}

export function OutsideAgentFields({
  service,
  connection,
  model,
  agents,
  onChange,
  onModel,
}: {
  service: AiService;
  connection: AiConnection;
  model: string | undefined;
  /** What the service offers to choose from, and how far reading that is. */
  agents: { list: AiModel[]; note: React.ReactNode };
  /** `called` is what the agent calls itself. */
  onChange: (patch: Partial<AiConnection>, called?: string) => void;
  onModel: (model: AiModel | undefined) => void;
}): React.JSX.Element {
  const id = useId();
  const [card, setCard] = useState<AgentCard | null>(null);
  const [looking, setLooking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const gone = useRef(false);
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
    };
  }, []);
  const place = PLACES[service.id];
  const { address = '', key = '', sendsTo } = connection;
  const elsewhere = (patch: Partial<AiConnection>): void => {
    setCard(null);
    setError(null);
    onChange({ ...patch, sendsTo: undefined });
  };
  const look = (): void => {
    setLooking(true);
    setError(null);
    void getBackend()
      .lookUpAgent({ service: service.id, address, ...(key === '' ? {} : { key }) })
      .then((found) => {
        if (gone.current) return;
        setCard(found);
        onChange({ sendsTo: found.sendsTo }, found.name);
      })
      .catch((err: unknown) => {
        if (gone.current) return;
        setCard(null);
        setError(errorMessage(err));
      })
      .finally(() => setLooking(false));
  };

  return (
    <>
      {place !== undefined && (
        <div className="field">
          <label className="field-label" htmlFor={`${id}-address`}>
            Address
          </label>
          <input
            id={`${id}-address`}
            className="input"
            value={address}
            placeholder={place.example}
            disabled={looking}
            aria-describedby={`${id}-address-hint`}
            onChange={(e) =>
              elsewhere({ address: e.target.value === '' ? undefined : e.target.value })
            }
          />
          <span className="field-hint" id={`${id}-address-hint`}>
            {place.hint}
          </span>
        </div>
      )}
      <KeyPicker
        label={place === undefined ? 'Key' : 'Key (if it needs one)'}
        value={key}
        host={sendsTo ?? connectionHost(connection)}
        suggestedName={service.id === 'a2a' ? 'my-agent' : service.id}
        empty={place === undefined ? 'Choose a key' : 'No key'}
        onChange={(next) => onChange({ key: next === '' ? undefined : next })}
      />
      {place?.keyHint !== undefined && <p className="field-hint">{place.keyHint}</p>}
      {service.agent === 'a2a' && (
        <div className="field">
          <div className="step-row">
            <button
              type="button"
              className="btn"
              disabled={looking || address.trim() === ''}
              onClick={look}
            >
              {looking ? 'Looking…' : sendsTo === undefined ? 'Look it up' : 'Look again'}
            </button>
          </div>
          {card !== null && <CardOf card={card} hasKey={key !== ''} />}
          {sendsTo !== undefined && (
            <p className="field-hint">
              Your texts go to <strong translate="no">{sendsTo}</strong>, and nowhere
              else. When the agent moves, Orchevia asks you first.
            </p>
          )}
          {error !== null && (
            <Notice inline variant="warn">
              {error}
            </Notice>
          )}
        </div>
      )}
      {service.agent === 'mistral' && (
        <div className="field">
          <label className="field-label" htmlFor={`${id}-agent`}>
            Agent
          </label>
          <select
            id={`${id}-agent`}
            className="input"
            value={model ?? ''}
            onChange={(e) =>
              onModel(agents.list.find((one) => one.id === e.target.value))
            }
          >
            {model === undefined && <option value="">Choose an agent</option>}
            {model !== undefined && !agents.list.some((one) => one.id === model) && (
              <option value={model}>{model}</option>
            )}
            {agents.list.map((one) => (
              <option key={one.id} value={one.id}>
                {one.name}
              </option>
            ))}
          </select>
          {agents.note}
        </div>
      )}
      <fieldset className="field ai-access">
        <legend className="field-label">What it does in its own system</legend>
        <Segmented
          label="What it does in its own system"
          value={connection.answersOnly === true ? 'answers' : 'acts'}
          options={WAYS}
          onChange={(way) =>
            onChange({ answersOnly: way === 'answers' ? true : undefined })
          }
        />
        <span className="field-hint">
          {connection.answersOnly === true
            ? 'Orchevia believes you: it asks this agent again when a step is repeated, and also in a rehearsal.'
            : 'Orchevia cannot see what it does there. So each task stands under “Sent and changed”, is never repeated without your yes, and is only shown in a rehearsal.'}
        </span>
      </fieldset>
    </>
  );
}
