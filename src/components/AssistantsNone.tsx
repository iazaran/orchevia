// For somebody whose work has no assistant: what is there for it instead.
import { mayEdit } from '../lib/backend';
import { shown } from '../lib/language';
import { recommendFor, WORK_ROLES, type PersonalProfile } from '../lib/personal';
import { madeFrom } from '../lib/your-words';
import { useAppStore } from '../store';
import { Icon } from './Icon';

const MOST = 4;

export function AssistantsNone({
  profile,
  onShowAll,
}: {
  profile: PersonalProfile;
  /** Left out when all are shown already. */
  onShowAll?: () => void;
}): React.JSX.Element {
  const workflows = useAppStore((s) => s.workflows);
  const templates = useAppStore((s) => s.builtinTemplates);
  const kinds = WORK_ROLES.filter(({ id }) => profile.roles.includes(id));
  const fits = recommendFor(profile);
  const ready = fits.templates
    .flatMap((id) => templates.find((template) => template.id === id) ?? [])
    .filter((template) => madeFrom(template, workflows) === undefined)
    .slice(0, MOST);
  const idea = shown(profile.ideas[0] ?? fits.ideas[0] ?? '');
  const draft = (): void => {
    const store = useAppStore.getState();
    store.setPendingIntent({ kind: 'generate', goal: idea });
    store.setView('workflows');
  };
  const look = (name: string): void => {
    const store = useAppStore.getState();
    store.setTemplateDomain('all');
    store.setTemplateQuery(name);
    store.setView('templates');
  };
  return (
    <section className="home-card assistants-none" aria-labelledby="assistants-none">
      <h2 className="section-title" id="assistants-none">
        The assistants here are for small businesses
      </h2>
      <p>
        Settings says what you do: {kinds.map(({ label }) => shown(label)).join(', ')}.
        None of the seven assistants is made for that. They are for a guest house, a shop
        or an office.
      </p>
      {ready.length > 0 && (
        <>
          <h3 id="assistants-none-ready">Ready-made workflows for what you do</h3>
          <ul className="home-ideas" aria-labelledby="assistants-none-ready">
            {ready.map((template) => (
              <li key={template.id}>
                <Icon name="file" size={16} />
                <span>{shown(template.name)}</span>
                <button
                  type="button"
                  className="btn"
                  aria-label={`Look at ${shown(template.name)} in Templates`}
                  onClick={() => look(template.name)}
                >
                  Look at it
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      {mayEdit() && idea !== '' && (
        <p>
          An AI can also draft a new workflow. It starts with this idea, and you can write
          another one: “{idea}”
        </p>
      )}
      <div className="assistants-none-ways">
        {mayEdit() && (
          <button
            type="button"
            className={ready.length > 0 ? 'btn' : 'btn btn-primary'}
            onClick={draft}
          >
            Draft a workflow with AI
          </button>
        )}
        {onShowAll !== undefined && (
          <button type="button" className="btn" onClick={onShowAll}>
            Show all assistants
          </button>
        )}
      </div>
    </section>
  );
}
