// What should happen with new messages: a ready helper, a draft in the own
// words, or a workflow that is there (v1.5.0).
import { MESSAGE_TEMPLATES, type MessageSource } from '../lib/chats';
import { shown } from '../lib/language';
import { useAppStore } from '../store';
import { openBuilder } from './BuildWithAi';
import { Icon } from './Icon';
import { Modal } from './Modal';

export function MessageStart({
  source,
  onClose,
}: {
  source: MessageSource;
  onClose: () => void;
}): React.JSX.Element {
  const templates = useAppStore((s) => s.builtinTemplates);
  const hasWorkflows = useAppStore((s) => s.workflows.length > 0);
  const store = useAppStore.getState;
  const go = (next: () => void): void => {
    store().setMessageSource(source);
    onClose();
    next();
  };
  const title = 'What should happen with new messages?';
  const ready = MESSAGE_TEMPLATES.flatMap((id) => {
    const found = templates.find((one) => one.id === id);
    return found === undefined ? [] : [found];
  });
  return (
    <Modal label={title} onClose={onClose} closeLabel="Close" maxWidth={720}>
      <h3 className="modal-title">{title}</h3>
      <div className="modal-body">
        <div className="choice-grid">
          {ready.map((one) => (
            <button
              key={one.id}
              type="button"
              className="choice-card"
              onClick={() => go(() => store().openTemplateSetup(one.id))}
            >
              <span className="choice-card-icon">
                <Icon name="chat" />
              </span>
              <span className="choice-card-text">
                <strong>{one.name}</strong>
                <span>{one.description}</span>
              </span>
            </button>
          ))}
          <button
            type="button"
            className="choice-card"
            onClick={() =>
              go(() => openBuilder(shown('When a customer sends a message, ')))
            }
          >
            <span className="choice-card-icon">
              <Icon name="sparkle" />
            </span>
            <span className="choice-card-text">
              <strong>Build with AI</strong>
              <span>Say in your own words what should happen. The AI drafts it.</span>
            </span>
          </button>
          {hasWorkflows && (
            <button
              type="button"
              className="choice-card"
              onClick={() =>
                go(() => {
                  store().setPendingAutomation({
                    kind: 'watcher',
                    workflowId: '',
                    preset: { kind: 'newMessage' },
                    nothingSaved: true,
                  });
                  store().setView('automations');
                })
              }
            >
              <span className="choice-card-icon">
                <Icon name="workflows" />
              </span>
              <span className="choice-card-text">
                <strong>One of my workflows</strong>
                <span>Choose the workflow that new messages should start.</span>
              </span>
            </button>
          )}
        </div>
      </div>
    </Modal>
  );
}
