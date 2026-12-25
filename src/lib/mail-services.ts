/**
 * Mail providers that let other programs read mail, by the end of an address.
 * Most want an app password: a second password only for programs. The desktop
 * signs in with TLS on port 993. Checked in December 2026.
 */

export interface MailService {
  name: string;
  host: string;
  /** The ends of its addresses. */
  domains: readonly string[];
  /** Where the person makes an app password, or turns the access on. */
  page?: string;
  /** What to do there, in one or two sentences. */
  how?: string;
}

const APP_PASSWORD =
  'Make an app password there: a second password that is only for programs.';

export const MAIL_SERVICES: readonly MailService[] = [
  {
    name: 'Gmail',
    host: 'imap.gmail.com',
    domains: ['gmail.com', 'googlemail.com'],
    page: 'https://myaccount.google.com/apppasswords',
    how: `${APP_PASSWORD} Google asks you to turn on 2-Step Verification first.`,
  },
  {
    name: 'iCloud Mail',
    host: 'imap.mail.me.com',
    domains: ['icloud.com', 'me.com', 'mac.com'],
    page: 'https://account.apple.com',
    how: 'Under Sign-In and Security, make an app-specific password.',
  },
  {
    name: 'Yahoo Mail',
    host: 'imap.mail.yahoo.com',
    domains: [
      'yahoo.com',
      'ymail.com',
      'rocketmail.com',
      'yahoo.co.uk',
      'yahoo.fr',
      'yahoo.de',
      'yahoo.es',
      'yahoo.it',
      'yahoo.ca',
      'yahoo.com.br',
      'yahoo.in',
      'yahoo.co.in',
    ],
    page: 'https://login.yahoo.com/account/security',
    how: APP_PASSWORD,
  },
  {
    name: 'AOL Mail',
    host: 'imap.aol.com',
    domains: ['aol.com'],
    page: 'https://login.aol.com/account/security',
    how: APP_PASSWORD,
  },
  {
    name: 'Fastmail',
    host: 'imap.fastmail.com',
    domains: ['fastmail.com', 'fastmail.fm'],
    page: 'https://app.fastmail.com/settings/security',
    how: APP_PASSWORD,
  },
  {
    name: 'GMX',
    host: 'imap.gmx.net',
    domains: ['gmx.net', 'gmx.de', 'gmx.at', 'gmx.ch'],
    how: 'In the settings of GMX, allow access through IMAP first.',
  },
  {
    name: 'GMX',
    host: 'imap.gmx.com',
    domains: ['gmx.com', 'gmx.us', 'gmx.co.uk', 'gmx.fr'],
    how: 'In the settings of GMX, allow access through IMAP first.',
  },
  {
    name: 'WEB.DE',
    host: 'imap.web.de',
    domains: ['web.de'],
    how: 'In the settings of WEB.DE, allow access through IMAP first.',
  },
  {
    name: 'T-Online',
    host: 'secureimap.t-online.de',
    domains: ['t-online.de', 'magenta.de'],
    how: 'It has its own password for mail programs. Make it in the customer center.',
  },
  {
    name: 'Zoho Mail',
    host: 'imap.zoho.com',
    domains: ['zohomail.com', 'zoho.com'],
    page: 'https://accounts.zoho.com/home#security/app_password',
    how: APP_PASSWORD,
  },
  {
    name: 'Zoho Mail',
    host: 'imap.zoho.eu',
    domains: ['zohomail.eu', 'zoho.eu'],
    page: 'https://accounts.zoho.eu/home#security/app_password',
    how: APP_PASSWORD,
  },
  {
    name: 'mailbox.org',
    host: 'imap.mailbox.org',
    domains: ['mailbox.org'],
  },
  { name: 'Posteo', host: 'posteo.de', domains: ['posteo.de', 'posteo.net'] },
  {
    name: 'Infomaniak',
    host: 'mail.infomaniak.com',
    domains: ['ik.me', 'ikmail.com', 'etik.com'],
  },
  { name: 'Runbox', host: 'mail.runbox.com', domains: ['runbox.com'] },
  { name: 'Orange', host: 'imap.orange.fr', domains: ['orange.fr', 'wanadoo.fr'] },
  { name: 'Free', host: 'imap.free.fr', domains: ['free.fr'] },
  { name: 'La Poste', host: 'imap.laposte.net', domains: ['laposte.net'] },
  { name: 'Telenet', host: 'imap.telenet.be', domains: ['telenet.be'] },
  {
    name: 'Proximus',
    host: 'imap.proximus.be',
    domains: ['proximus.be', 'skynet.be'],
  },
  { name: 'Ziggo', host: 'imap.ziggo.nl', domains: ['ziggo.nl'] },
  { name: 'KPN', host: 'imap.kpnmail.nl', domains: ['kpnmail.nl'] },
  { name: 'Libero', host: 'imapmail.libero.it', domains: ['libero.it'] },
  { name: 'Virgilio', host: 'in.virgilio.it', domains: ['virgilio.it'] },
  { name: 'Seznam', host: 'imap.seznam.cz', domains: ['seznam.cz'] },
  { name: 'WP', host: 'imap.wp.pl', domains: ['wp.pl'] },
  { name: 'Onet', host: 'imap.poczta.onet.pl', domains: ['onet.pl', 'op.pl'] },
  { name: 'Xfinity', host: 'imap.comcast.net', domains: ['comcast.net'] },
  {
    name: 'Yandex Mail',
    host: 'imap.yandex.com',
    domains: ['yandex.com', 'yandex.ru', 'ya.ru'],
    page: 'https://id.yandex.com/security/app-passwords',
    how: APP_PASSWORD,
  },
  {
    name: 'Mail.ru',
    host: 'imap.mail.ru',
    domains: ['mail.ru', 'inbox.ru', 'list.ru', 'bk.ru'],
    how: 'It wants a password for external apps. Make it in the security settings.',
  },
  {
    name: 'Naver',
    host: 'imap.naver.com',
    domains: ['naver.com'],
    how: 'In the settings of Naver Mail, allow access through IMAP first.',
  },
  {
    name: 'QQ Mail',
    host: 'imap.qq.com',
    domains: ['qq.com', 'foxmail.com'],
    how: 'It wants an authorization code in place of the password. Make it in its settings.',
  },
];

const MICROSOFT: readonly string[] = [
  'outlook.com',
  'hotmail.com',
  'live.com',
  'msn.com',
  'hotmail.fr',
];

const REFUSING: readonly { domains: readonly string[]; why: string }[] = [
  {
    domains: MICROSOFT,
    why: 'Outlook and Hotmail no longer let programs sign in with a password. Choose “Outlook or Microsoft 365” instead.',
  },
  {
    domains: ['proton.me', 'protonmail.com', 'pm.me'],
    why: 'Proton Mail does not let other programs read its mails directly. Forward the mails you need to a mailbox at another provider and watch that one.',
  },
  {
    domains: ['tutanota.com', 'tuta.com', 'tuta.io'],
    why: 'Tuta does not let other programs read its mails. Use a mailbox at another provider.',
  },
];

const ending = (address: string): string =>
  address.trim().toLowerCase().split('@').at(-1) ?? '';

/** Who runs the mailbox of an address. Undefined for an own domain. */
export function mailServiceOf(address: string): MailService | undefined {
  if (!address.includes('@')) return undefined;
  const domain = ending(address);
  return MAIL_SERVICES.find((service) => service.domains.includes(domain));
}

/** Who runs a server, for the hint on its password. */
export function mailServiceAt(host: string): MailService | undefined {
  const wanted = host.trim().toLowerCase();
  return MAIL_SERVICES.find((service) => service.host === wanted);
}

/** Whether Microsoft has the mails of an address or server. */
export const isMicrosoftMail = (address: string, host = ''): boolean =>
  MICROSOFT.includes(ending(address)) ||
  /(^|\.)(office365|outlook)\.com$/.test(host.trim().toLowerCase());

/** Why the mails of an address or server cannot be read. */
export function mailRefused(address: string, host = ''): string | null {
  const domain = ending(address);
  const found = REFUSING.find((one) => one.domains.includes(domain));
  if (found !== undefined) return found.why;
  return isMicrosoftMail(address, host)
    ? 'Microsoft 365 no longer lets programs sign in with a password. Choose “Outlook or Microsoft 365” instead.'
    : null;
}
