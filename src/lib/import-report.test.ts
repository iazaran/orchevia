import { beforeEach, expect, it } from 'vitest';
import pinned from '../test/n8n/pinned.json';
import { __setMockBackendForTests, type Backend } from './backend';
import { withDone, type ImportReport } from './import-report';
import { fromN8n } from './n8n-import';
import { createEmptyWorkflow } from './workflow';

const { report } = fromN8n(pinned, new Date('2026-12-24T09:00:00Z'));
let backend: Backend;
let id = '';
beforeEach(async () => {
  localStorage.clear();
  backend = __setMockBackendForTests();
  id = (await backend.saveWorkflow(createEmptyWorkflow('News'))).id;
});

it('stays with the workflow until the workflow is deleted', async () => {
  expect(await backend.importReport(id)).toBeNull();
  await backend.saveImportReport(id, report);
  const done = withDone(report, report.lines[0]?.id ?? '', true);
  await backend.saveImportReport(id, done);
  expect(await backend.importReport(id)).toEqual(done);
  await backend.deleteWorkflow(id);
  expect(await backend.importReport(id)).toBeNull();
  await expect(backend.saveImportReport(id, report)).rejects.toThrow(
    'This workflow was deleted.',
  );
});

it('has a limit', async () => {
  const [line] = report.lines;
  const long: ImportReport = {
    ...report,
    lines: Array.from({ length: 2_001 }, (_, at) => ({ ...line!, id: String(at) })),
  };
  await expect(backend.saveImportReport(id, long)).rejects.toThrow('too long');
  const wide: ImportReport = {
    ...report,
    lines: [{ ...line!, notes: ['x'.repeat(2_100_000)] }],
  };
  await expect(backend.saveImportReport(id, wide)).rejects.toThrow('too long');
  expect(await backend.importReport(id)).toBeNull();
});
