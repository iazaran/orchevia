import { getBackend } from '../lib/backend';
import { errorMessage } from '../lib/errors';
import { webLinkOk } from '../lib/updates';
import { useAppStore } from '../store';
import { confirmDialog } from './ConfirmDialog';

/** Open a link from a text of somebody else, after showing where it goes. */
export function askToOpen(href: string): void {
  const { pushUiNotice } = useAppStore.getState();
  if (!webLinkOk(href)) {
    pushUiNotice({
      content: 'Only web (http, https) and mail links can be opened.',
      variant: 'warn',
    });
    return;
  }
  void confirmDialog({
    title: 'Open this link?',
    message: href,
    confirmLabel: href.startsWith('mailto:') ? 'Open in mail app' : 'Open in browser',
  }).then((ok) => {
    if (!ok) return;
    return getBackend()
      .openLink(href)
      .catch((err: unknown) => {
        pushUiNotice({ content: errorMessage(err), variant: 'error' });
      });
  });
}
