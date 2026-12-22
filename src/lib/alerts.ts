/** Services that get the same events as the Inbox. Mirrors `alerts.rs`. */
export type AlertKind = 'ntfy' | 'slack' | 'discord' | 'teams' | 'email' | 'webhook';
/** A paired phone or browser adds and removes itself. */
export type AlertTarget = AlertKind | 'browser';

export interface AlertChannel {
  /** Empty for a new one. */
  id: string;
  kind: AlertTarget;
  name: string;
  enabled: boolean;
  /** The service's host, or the shortened address that gets the email. */
  target: string;
  /** Names the address in the credential store; set by the app. */
  addressId?: string;
  lastError?: string;
  /** The paired browser that gets these alerts. */
  browser?: string;
}

/** Write only: the app stores it in the computer's credential store. */
export type AlertAddress =
  | { type: 'url'; url: string }
  | {
      type: 'email';
      host: string;
      port: number;
      user: string;
      password: string;
      from: string;
      to: string;
    };

export interface AlertKindInfo {
  kind: AlertKind;
  label: string;
  /** How to get the address. */
  help: string;
  placeholder: string;
}

export const ALERT_KINDS: readonly AlertKindInfo[] = [
  {
    kind: 'ntfy',
    label: 'Phone (ntfy app)',
    help: 'Install the free ntfy app on your phone, choose Subscribe to topic and enter the last part of this address. Anyone who knows the topic can read it, so keep the long name.',
    placeholder: 'https://ntfy.sh/my-topic',
  },
  {
    kind: 'slack',
    label: 'Slack',
    help: 'In Slack, create an app with an incoming webhook for your channel, then paste its address.',
    placeholder: 'https://hooks.slack.com/services/…',
  },
  {
    kind: 'discord',
    label: 'Discord',
    help: 'In the channel settings, open Integrations, create a webhook and copy its address.',
    placeholder: 'https://discord.com/api/webhooks/…',
  },
  {
    kind: 'teams',
    label: 'Microsoft Teams',
    help: 'In the channel, open Workflows, add the one that posts when a webhook request is received, and copy its address.',
    placeholder: 'https://…',
  },
  {
    kind: 'email',
    label: 'Email',
    help: 'Orchevia sends through your own mail server. Gmail, Outlook and others need an app password instead of your normal one.',
    placeholder: '',
  },
  {
    kind: 'webhook',
    label: 'Other webhook',
    help: 'Orchevia sends a POST request with JSON: event, title, body, runId and sentAt.',
    placeholder: 'https://example.com/hook',
  },
];

export function alertKind(kind: AlertKind): AlertKindInfo {
  const info = ALERT_KINDS.find((item) => item.kind === kind);
  if (info === undefined) throw new Error(`Unknown alert service: ${kind}`);
  return info;
}

/** An address that nobody guesses, because the topic is also the password. */
export function newNtfyAddress(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(10));
  const topic = [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  return `https://ntfy.sh/orchevia-${topic}`;
}
