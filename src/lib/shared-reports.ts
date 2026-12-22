import { readLocal, writeLocal } from './storage';

/** Mirrors `share::Link`: a link to one run report. Times are Unix milliseconds. */
export interface SharedReport {
  id: string;
  /** Holds the key after `#`. Whoever has it can read the report. */
  url: string;
  runId: string;
  title: string;
  createdAt: number;
  expiresAt: number;
}
export interface SharedReports {
  /** Why no link can be made or deleted now. */
  issue: string | null;
  links: SharedReport[];
}
export const SHARE_DAYS = [1, 7, 30];
/** Mirrors `MAX_SHARED_REPORTS` in `shared_reports.rs`. */
const MAX_LINKS = 20;
const dayMs = 86_400_000;
const storageKey = 'orchevia.mock-shared-reports.v1';

const random = (length: number): string =>
  btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(length))))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');

/** Links in the browser preview: the same rules, but nothing leaves the page. */
export class MockSharedReports {
  private active(device: string): SharedReport[] {
    const raw = readLocal(storageKey);
    const saved = raw
      ? (JSON.parse(raw) as { device: string; links: SharedReport[] })
      : null;
    if (saved?.device !== device) return [];
    return saved.links.filter((link) => link.expiresAt > Date.now());
  }
  private save(device: string, links: SharedReport[]): void {
    writeLocal(storageKey, JSON.stringify({ device, links }));
  }
  list(access: { device: string; issue: string | null }): SharedReports {
    const links = this.active(access.device);
    this.save(access.device, links);
    return { issue: access.issue, links };
  }
  create(
    access: { device: string; issue: string | null },
    report: {
      runId: string;
      title: string;
      text: string | undefined;
      finished: boolean;
      finishedAt: string | null;
    },
    days: number,
  ): SharedReport {
    if (!SHARE_DAYS.includes(days)) throw new Error('Choose 1, 7 or 30 days.');
    if (access.issue !== null) throw new Error(access.issue);
    const links = this.active(access.device);
    if (links.length >= MAX_LINKS)
      throw new Error(
        'Your account has 20 active report links. Delete one on this or another computer first.',
      );
    if (!report.finished) throw new Error('Wait until the run has finished.');
    const { title, text, finishedAt } = report;
    if (text === undefined || text.trim() === '')
      throw new Error('This run has no report.');
    const content = JSON.stringify({ title, text, finishedAt });
    // The nonce and the tag of the encryption, then four characters for three bytes.
    if (((new TextEncoder().encode(content).length + 28) * 4) / 3 > 200_000)
      throw new Error('This report is too long for a link. Save it as a file instead.');
    const id = random(16);
    const now = Date.now();
    const link = {
      id,
      url: `https://orchevia.example/r/${id}#${random(32)}`,
      runId: report.runId,
      title,
      createdAt: now,
      expiresAt: now + days * dayMs,
    };
    this.save(access.device, [link, ...links]);
    return link;
  }
  delete(access: { device: string; issue: string | null }, id: string): void {
    if (access.issue !== null) throw new Error(access.issue);
    this.save(
      access.device,
      this.active(access.device).filter((link) => link.id !== id),
    );
  }
}
