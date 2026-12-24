import { mayEdit } from '../lib/backend';
import { DEMO_TEMPLATES, type DemoId } from '../lib/catch-demos';
import { useAppStore } from '../store';
import { CatchDemos } from './CatchDemos';
import { Modal } from './Modal';

/** The demos as a window of the app. */
export function CatchDemosWindow({ first }: { first: DemoId }): React.JSX.Element {
  const setDemo = useAppStore((s) => s.setDemo);
  const close = (): void => setDemo(null);
  const open = (demo: DemoId): void => {
    const { builtinTemplates, setTemplateDomain, setTemplateQuery, setView } =
      useAppStore.getState();
    const id = DEMO_TEMPLATES[demo];
    setTemplateDomain('all');
    setTemplateQuery(builtinTemplates.find((one) => one.id === id)?.name ?? '');
    setView('templates');
    close();
  };
  return (
    <Modal
      label="Watch it catch a mistake"
      onClose={close}
      onBackdrop={close}
      maxWidth={860}
    >
      <h3 className="modal-title">Watch it catch a mistake</h3>
      <div className="modal-body">
        <CatchDemos first={first} {...(mayEdit() && { onOpen: open })} />
      </div>
    </Modal>
  );
}
