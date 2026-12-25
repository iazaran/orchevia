/** What a chosen backup holds. */
import { locale } from './language';
export interface BackupSummary {
  /** Absent for a plain copy of a database file. */
  createdAt?: string;
  version?: string;
  workflows: number;
  runs: number;
  automations: number;
}

function count(amount: number, one: string, many: string): string {
  return `${amount.toLocaleString(locale())} ${amount === 1 ? one : many}`;
}

/** "Saved on 22 Dec 2026 by Orchevia 1.1.0: 12 workflows, 1 run and …". */
export function describeBackup(backup: BackupSummary): string {
  const saved = backup.createdAt === undefined ? NaN : Date.parse(backup.createdAt);
  const origin = [
    Number.isNaN(saved)
      ? ''
      : `on ${new Date(saved).toLocaleString(locale(), { dateStyle: 'medium', timeStyle: 'short' })}`,
    backup.version === undefined ? '' : `by Orchevia ${backup.version}`,
  ].filter((part) => part !== '');
  const contents = `${count(backup.workflows, 'workflow', 'workflows')}, ${count(backup.runs, 'run', 'runs')} and ${count(backup.automations, 'schedule or watcher', 'schedules and watchers')}`;
  return origin.length === 0
    ? `This file has ${contents}.`
    : `Saved ${origin.join(' ')}: ${contents}.`;
}
