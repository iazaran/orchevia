import {
  siAirbnb,
  siAirtable,
  siAmp,
  siArxiv,
  siAsana,
  siAtlassian,
  siBitly,
  siBox,
  siBrave,
  siBrevo,
  siCaldotcom,
  siCalendly,
  siClaude,
  siClickup,
  siCline,
  siClockify,
  siCloudflare,
  siCursor,
  siDatadog,
  siDeepl,
  siDigitalocean,
  siDiscord,
  siDropbox,
  siDuckduckgo,
  siElasticsearch,
  siFfmpeg,
  siFigma,
  siFirebase,
  siGit,
  siGithub,
  siGithubcopilot,
  siGitlab,
  siGoogle,
  siGoogleanalytics,
  siGooglebigquery,
  siGooglechrome,
  siGooglegemini,
  siGooglemaps,
  siGrafana,
  siHomeassistant,
  siHubspot,
  siHuggingface,
  siIntercom,
  siJetbrains,
  siJira,
  siKimi,
  siKubernetes,
  siLangchain,
  siLinear,
  siMailchimp,
  siMapbox,
  siMarkdown,
  siMermaid,
  siMeta,
  siMiro,
  siMistralai,
  siMongodb,
  siN8n,
  siNeon,
  siNetlify,
  siNotion,
  siObsidian,
  siOdoo,
  siOllama,
  siOpencode,
  siPandoc,
  siPerplexity,
  siPostgresql,
  siPosthog,
  siPostman,
  siPython,
  siQwen,
  siReplicate,
  siSage,
  siSemrush,
  siSentry,
  siShopify,
  siShortcut,
  siSonarqubeserver,
  siSquare,
  siStrava,
  siStripe,
  siSupabase,
  siTelegram,
  siTerraform,
  siTicktick,
  siTodoist,
  siTrello,
  siVercel,
  siWebflow,
  siWhatsapp,
  siWikipedia,
  siWoocommerce,
  siWordpress,
  siXero,
  siXiaomi,
  siYoutube,
  siZapier,
  siZotero,
  type SimpleIcon,
} from 'simple-icons';
import { Icon, type IconName } from './Icon';

/*
 * Brand marks for the apps (MCP setups) and AI CLIs Orchevia connects to, so
 * people find theirs at a glance. The glyphs come from Simple Icons (CC0);
 * brands that asked Simple Icons to leave them out (Microsoft, Slack, AWS…)
 * get their initials on their colour instead. They only name the service:
 * no endorsement is implied.
 */

/** MCP setup or business app id → its brand glyph. */
const MCP_ICONS: Record<string, SimpleIcon> = {
  'google-workspace': siGoogle,
  notion: siNotion,
  markitdown: siMarkdown,
  pandoc: siPandoc,
  todoist: siTodoist,
  zapier: siZapier,
  airtable: siAirtable,
  intercom: siIntercom,
  'hugging-face': siHuggingface,
  replicate: siReplicate,
  miro: siMiro,
  mermaid: siMermaid,
  jira: siJira,
  rovo: siAtlassian,
  mapbox: siMapbox,
  'google-developer': siGoogle,
  digitalocean: siDigitalocean,
  cloudflare: siCloudflare,
  brevo: siBrevo,
  clockify: siClockify,
  github: siGithub,
  gitlab: siGitlab,
  linear: siLinear,
  shortcut: siShortcut,
  sentry: siSentry,
  'brave-search': siBrave,
  perplexity: siPerplexity,
  arxiv: siArxiv,
  wikipedia: siWikipedia,
  'google-maps': siGooglemaps,
  'cloudflare-docs': siCloudflare,
  supabase: siSupabase,
  postgres: siPostgresql,
  stripe: siStripe,
  posthog: siPosthog,
  neon: siNeon,
  mongodb: siMongodb,
  grafana: siGrafana,
  git: siGit,
  obsidian: siObsidian,
  figma: siFigma,
  vercel: siVercel,
  firebase: siFirebase,
  netlify: siNetlify,
  webflow: siWebflow,
  clickup: siClickup,
  trello: siTrello,
  calendly: siCalendly,
  'google-analytics': siGoogleanalytics,
  square: siSquare,
  xero: siXero,
  airbnb: siAirbnb,
  strava: siStrava,
  'youtube-transcript': siYoutube,
  duckduckgo: siDuckduckgo,
  hubspot: siHubspot,
  asana: siAsana,
  box: siBox,
  'wordpress-com': siWordpress,
  'shopify-dev': siShopify,
  deepl: siDeepl,
  zotero: siZotero,
  'home-assistant': siHomeassistant,
  n8n: siN8n,
  'chrome-devtools': siGooglechrome,
  postman: siPostman,
  sonarqube: siSonarqubeserver,
  datadog: siDatadog,
  elasticsearch: siElasticsearch,
  bigquery: siGooglebigquery,
  kubernetes: siKubernetes,
  terraform: siTerraform,
  odoo: siOdoo,
  sage: siSage,
  woocommerce: siWoocommerce,
  dropbox: siDropbox,
  'cal-com': siCaldotcom,
  ticktick: siTicktick,
  mailchimp: siMailchimp,
  bitly: siBitly,
  semrush: siSemrush,
  telegram: siTelegram,
  discord: siDiscord,
  whatsapp: siWhatsapp,
  'whatsapp-twilio': siWhatsapp,
};

/** Brands without a glyph here: initials on the brand's own colour. */
const MCP_MARKS: Record<string, { mark: string; color: string }> = {
  'microsoft-365': { mark: 'M365', color: '#0078D4' },
  'microsoft-learn': { mark: 'ML', color: '#0078D4' },
  'openai-docs': { mark: 'OA', color: '#10A37F' },
  slack: { mark: 'S', color: '#4A154B' },
  monday: { mark: 'M', color: '#FF3D57' },
  canva: { mark: 'C', color: '#00C4CC' },
  'aws-knowledge': { mark: 'AWS', color: '#232F3E' },
  context7: { mark: 'C7', color: '#059669' },
  exa: { mark: 'exa', color: '#1F40ED' },
  firecrawl: { mark: 'FC', color: '#EA580C' },
  tavily: { mark: 'T', color: '#7C3AED' },
  playwright: { mark: 'PW', color: '#2EAD33' },
  lovable: { mark: 'L', color: '#E8416B' },
  maestro: { mark: 'M', color: '#5B4BDB' },
  'mobile-mcp': { mark: 'MO', color: '#4F46E5' },
  granola: { mark: 'G', color: '#3F7D3F' },
  fireflies: { mark: 'F', color: '#5A3FFF' },
  excel: { mark: 'X', color: '#217346' },
  attio: { mark: 'A', color: '#1C1C1C' },
  pipedrive: { mark: 'P', color: '#1A9B4B' },
  klaviyo: { mark: 'K', color: '#232426' },
  kiwi: { mark: 'K', color: '#00A991' },
  'open-meteo': { mark: 'OM', color: '#F59E0B' },
  apify: { mark: 'A', color: '#20A34E' },
  pennylane: { mark: 'P', color: '#03665D' },
  billit: { mark: 'B', color: '#1F3C88' },
  lexware: { mark: 'L', color: '#D0021B' },
  sevdesk: { mark: 'sev', color: '#C93A31' },
  moneybird: { mark: 'M', color: '#1B5CC4' },
  holded: { mark: 'H', color: '#D8344F' },
  onedrive: { mark: 'OD', color: '#0364B8' },
  sharepoint: { mark: 'S', color: '#03787C' },
  calendar: { mark: 'C', color: '#0F6CBD' },
  todo: { mark: 'T', color: '#3158D8' },
  'azure-devops': { mark: 'AD', color: '#0078D4' },
  fastmail: { mark: 'F', color: '#243959' },
  readwise: { mark: 'R', color: '#1F2937' },
  tally: { mark: 'T', color: '#2F2F2F' },
  qonto: { mark: 'Q', color: '#1D1D1B' },
  mollie: { mark: 'M', color: '#1A1A1A' },
  teams: { mark: 'T', color: '#4B53BC' },
};

/** Local setups drawn with Orchevia's own line icons. */
const MCP_LINE_ICONS: Record<string, IconName> = {
  filesystem: 'folder',
  memory: 'memory',
  time: 'clock',
  fetch: 'compass',
  conversations: 'chat',
};

/** Built-in CLI adapters, More-CLIs presets and local tools → their brand glyph. */
const CLI_ICONS: Record<string, SimpleIcon> = {
  claude: siClaude,
  muse: siMeta,
  antigravity: siGoogle,
  gemini: siGooglegemini,
  opencode: siOpencode,
  copilot: siGithubcopilot,
  cursor: siCursor,
  qwen: siQwen,
  amp: siAmp,
  ollama: siOllama,
  vibe: siMistralai,
  kimi: siKimi,
  cline: siCline,
  junie: siJetbrains,
  rovodev: siAtlassian,
  dcode: siLangchain,
  mimo: siXiaomi,
  // Local tools on Settings → Tools & folders.
  git: siGit,
  gh: siGithub,
  ffmpeg: siFfmpeg,
  pandoc: siPandoc,
  python: siPython,
};

const CLI_MARKS: Record<string, { mark: string; color: string }> = {
  codex: { mark: 'C', color: '#10A37F' },
  custom: { mark: '>_', color: '#475569' },
  imagemagick: { mark: 'IM', color: '#7B3FA0' },
};

/** Whether light text reads better than dark text on `hex` (WCAG luminance). */
function darkBackground(hex: string): boolean {
  const value = hex.replace('#', '');
  const channel = (i: number): number => {
    const c = parseInt(value.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const luminance = 0.2126 * channel(0) + 0.7152 * channel(2) + 0.0722 * channel(4);
  // Contrast with white vs with near-black (#111).
  return 1.05 / (luminance + 0.05) >= (luminance + 0.05) / 0.0555;
}

/** A tone for a name with no brand colour, stable across renders. */
function toneFor(id: string): string {
  const tones = ['#4f86ff', '#7c5cf6', '#0ea5a4', '#d97706', '#db2777', '#0891b2'];
  let hash = 0;
  for (const ch of id) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return tones[hash % tones.length] ?? '#4f86ff';
}

/** Up to two capitals of a name: GitHub → GH, Slack → S. */
export function initials(name: string): string {
  const capitals = name.match(/[A-Z0-9]/g) ?? [];
  return (
    capitals.length >= 2 ? capitals.slice(0, 2).join('') : name.charAt(0)
  ).toUpperCase();
}

type Look =
  | { kind: 'glyph'; icon: SimpleIcon }
  | { kind: 'mark'; mark: string; color: string }
  | { kind: 'line'; icon: IconName };

function mcpLook(id: string, name: string): Look {
  const glyph = MCP_ICONS[id];
  if (glyph !== undefined) return { kind: 'glyph', icon: glyph };
  const line = MCP_LINE_ICONS[id];
  if (line !== undefined) return { kind: 'line', icon: line };
  return {
    kind: 'mark',
    ...(MCP_MARKS[id] ?? { mark: initials(name), color: toneFor(id) }),
  };
}

function cliLook(id: string, name: string): Look {
  const glyph = CLI_ICONS[id];
  if (glyph !== undefined) return { kind: 'glyph', icon: glyph };
  return {
    kind: 'mark',
    ...(CLI_MARKS[id] ?? { mark: initials(name), color: toneFor(id) }),
  };
}

/** Whether an MCP setup has its own brand glyph (tests keep the list honest). */
export function hasMcpGlyph(id: string): boolean {
  return Object.hasOwn(MCP_ICONS, id);
}

/**
 * A rounded app tile: the brand glyph on the brand colour, the brand's
 * initials when there is no glyph, or a line icon for local tools. Decorative:
 * the text next to it names the service.
 */
export function BrandIcon({
  kind,
  id,
  name,
  size = 36,
  className,
}: {
  kind: 'mcp' | 'cli';
  id: string;
  name: string;
  size?: number;
  className?: string;
}): React.JSX.Element {
  const look = kind === 'mcp' ? mcpLook(id, name) : cliLook(id, name);
  const color =
    look.kind === 'glyph'
      ? `#${look.icon.hex}`
      : look.kind === 'mark'
        ? look.color
        : null;
  const light = color === null ? false : !darkBackground(color);
  const style = {
    '--brand-size': `${String(size)}px`,
    ...(color === null ? {} : { '--brand': color }),
  } as React.CSSProperties;
  const classes = [
    'brand-icon',
    look.kind === 'line' ? 'is-line' : '',
    light ? 'is-light' : '',
    className ?? '',
  ]
    .filter((c) => c !== '')
    .join(' ');
  return (
    <span className={classes} style={style} aria-hidden="true" data-brand={id}>
      {look.kind === 'glyph' && (
        <svg viewBox="0 0 24 24" focusable="false">
          <path d={look.icon.path} />
        </svg>
      )}
      {look.kind === 'mark' && (
        <span
          className="brand-icon-mark"
          style={{ fontSize: Math.round(size * (look.mark.length > 2 ? 0.28 : 0.38)) }}
        >
          {look.mark}
        </span>
      )}
      {look.kind === 'line' && <Icon name={look.icon} size={Math.round(size * 0.55)} />}
    </span>
  );
}
