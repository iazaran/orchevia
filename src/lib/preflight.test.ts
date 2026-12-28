import { beforeEach, expect, it } from 'vitest';
import { createDefaultProfile } from './agents';
import { __setMockBackendForTests } from './backend';
import {
  readyLine,
  sorted,
  whereText,
  withAiChecks,
  type Finding,
  type PreflightReport,
} from './preflight';
import type { Schedule } from './scheduler';
import { createEmptyWorkflow, type NodeConfig, type Workflow } from './workflow';

let backend: ReturnType<typeof __setMockBackendForTests>;
beforeEach(() => {
  backend = __setMockBackendForTests();
});

const finding = (more: Partial<Finding>): Finding => ({
  code: 'x',
  kind: 'step',
  severity: 'stops',
  problem: 'Something is wrong.',
  fix: 'Change it.',
  place: 'step',
  ...more,
});
function withStep(type: Workflow['nodes'][number]['type'], config: NodeConfig): Workflow {
  const workflow = createEmptyWorkflow('Test');
  workflow.nodes.splice(1, 0, { id: 'a', type, position: { x: 0, y: 0 }, config });
  workflow.edges = [
    { id: 'e1', source: workflow.nodes[0]?.id ?? '', target: 'a' },
    { id: 'e2', source: 'a', target: workflow.nodes[2]?.id ?? '' },
  ];
  return workflow;
}
const wrong = ({ findings }: PreflightReport): string[] =>
  findings.filter((one) => one.fix !== undefined).map((one) => one.code);
const every = (workflow: Workflow, more: Partial<Schedule> = {}): Schedule => ({
  id: 's',
  name: 'Every night',
  workflowId: workflow.id,
  kind: { kind: 'daily', hour: 3, minute: 0 },
  timezone: 'utc',
  enabled: true,
  trusted: true,
  missedPolicy: 'skip',
  ...more,
});

it('counts what stops a start before what only may', () => {
  const stop = finding({});
  const may = finding({ severity: 'mayStop' });
  expect(readyLine(sorted([]))).toBe('Ready');
  expect(readyLine(sorted([finding({ severity: 'fine' })]))).toBe('Ready');
  expect(readyLine(sorted([stop, may]))).toBe('1 thing to fix first');
  expect(readyLine(sorted([stop, stop]))).toBe('2 things to fix first');
  expect(readyLine(sorted([may, may]))).toBe('Ready, but 2 things may stop it');
});

it('names the steps and the workflow that has them', () => {
  expect(whereText(finding({}))).toBe('');
  expect(whereText(finding({ step: 'Read' }))).toBe('Step “Read”');
  expect(
    whereText(finding({ step: 'Read', alsoIn: ['Write'], workflow: 'Collect' })),
  ).toBe('Steps “Read”, “Write” in the workflow “Collect”');
});

it('names a step that is not finished, and a mailbox that is missing', async () => {
  const by = { kind: 'person', inputs: {} } as const;
  const open = withStep('message', { unfinished: 'Choose the channel again.' });
  const { findings } = await backend.preflight(open, by);
  expect(findings.map((one) => one.problem)).toContain(
    'This step is not finished. Choose the channel again.',
  );
  const facts = withStep('data', {
    data: {
      source: 'Welcome, Noor.',
      changes: [
        { op: 'check', sources: [{ name: 'Mails', from: 'mail', text: 'Noor' }] },
      ],
    },
  });
  expect(wrong(await backend.preflight(facts, by))).toEqual(['source-mailbox-missing']);
});

it('fetches nothing when nothing may leave this computer', async () => {
  const workflow = withStep('approval', {});
  workflow.defaults = { repoDir: '/code/app', worktree: true, worktreeFresh: true };
  await backend.saveWorkflow(workflow);
  const by = { kind: 'person', inputs: {} } as const;
  expect(wrong(await backend.preflight(workflow, by))).toEqual([]);
  const local = { ...workflow, limits: { privacy: { mayLeave: 'local' as const } } };
  expect(wrong(await backend.preflight(local, by))).toEqual(['local-copy-from-server']);
  await backend.saveWorkflow(local);
  await expect(backend.runWorkflow(local.id, {})).rejects.toThrow(
    'nothing may leave this computer',
  );
  // Practice makes no copy.
  await backend.runWorkflow(local.id, {}, { rehearsal: true });
});

it('uses the last check of an AI while nothing changed since', () => {
  const unknown = finding({
    code: 'ai-sign-in-unknown',
    severity: 'fine',
    profileId: 'a',
  });
  const after = (status: 'passed' | 'failed', changed = false): Finding | undefined =>
    withAiChecks([unknown], new Map([['a', { status, changed }]]))[0];
  expect(after('passed')?.fix).toBeUndefined();
  expect(after('failed')?.severity).toBe('mayStop');
  expect(after('passed', true)).toBe(unknown);
  expect(withAiChecks([unknown], new Map())[0]).toBe(unknown);
});

it('finds a key that is missing or not allowed for the host, and asks nobody', async () => {
  const workflow = withStep('http', {
    http: {
      method: 'get',
      url: 'https://api.example.com/secret?q=1',
      auth: { type: 'bearer', key: 'news' },
    },
  });
  const by = { kind: 'person', inputs: {} } as const;
  expect(wrong(await backend.preflight(workflow, by))).toEqual(['key-missing']);
  await backend.saveKey('news', 'a-secret-value', ['other.example.com']);
  const report = await backend.preflight(workflow, by);
  expect(wrong(report)).toEqual(['key-not-allowed']);
  expect(JSON.stringify(report)).not.toContain('secret');
  await backend.saveKey('news', 'a-secret-value', ['api.example.com']);
  expect(await backend.preflight(workflow, by)).toMatchObject({
    findings: [],
    contacts: ['api.example.com'],
  });
});

it('finds a business app that is not connected, and names where it leads', async () => {
  const workflow = withStep('http', {
    appAction: {
      app: 'odoo',
      action: 'find-customer',
      account: 'Shop',
      fields: { name: 'Ann' },
    },
  });
  const by = { kind: 'person', inputs: {} } as const;
  const before = await backend.preflight(workflow, by);
  expect(wrong(before)).toEqual(['app-connection-missing']);
  expect(before.contacts).toEqual([]);
  const { companies } = await backend.saveAppConnection({
    app: 'odoo',
    name: 'Shop',
    settings: { address: 'shop.example.com' },
    key: 'a-key',
  });
  // The key opens several, so the person chooses one.
  const [first] = companies;
  if (first !== undefined) {
    expect(wrong(await backend.preflight(workflow, by))).toEqual([
      'app-connection-missing',
    ]);
    await backend.chooseAppCompany('odoo', 'Shop', first.id);
  }
  const after = await backend.preflight(workflow, by);
  expect(wrong(after)).toEqual([]);
  expect(after.contacts).toEqual(['shop.example.com']);
});

it('finds an empty field only where nobody is there to fill it in', async () => {
  const workflow = withStep('approval', { message: 'Go on?' });
  workflow.inputs = [
    { name: 'month', label: 'Month', required: true, options: ['May', 'June'] },
  ];
  const by = (inputs: Record<string, string>): Promise<PreflightReport> =>
    backend.preflight(workflow, {
      kind: 'schedule',
      schedule: every(workflow, { inputs }),
    });
  expect(
    wrong(await backend.preflight(workflow, { kind: 'person', inputs: {} })),
  ).toEqual([]);
  const report = await by({});
  expect(wrong(report)).toEqual(['input-required', 'waits-for-approval']);
  expect(report.findings[0]?.problem).toContain('“Month” has no value');
  expect(wrong(await by({ month: 'July' }))).toEqual([
    'input-invalid',
    'waits-for-approval',
  ]);
  expect(wrong(await by({ month: 'June' }))).toEqual(['waits-for-approval']);
});

it('says when a schedule may not do what its workflow does', async () => {
  const profile = createDefaultProfile('claude');
  await backend.saveAgentProfile(profile);
  const workflow = withStep('agent', { agentProfileId: profile.id, prompt: 'Write' });
  const schedule = every(workflow, { trusted: false });
  expect(
    wrong(await backend.preflight(workflow, { kind: 'schedule', schedule })),
  ).toEqual(['start-not-allowed', 'ai-sign-in-unknown']);
});

it('checks what is saved for a browser that may only look', async () => {
  const workflow = withStep('approval', { message: 'Go on?' });
  await backend.saveWorkflow(workflow);
  await backend.saveSchedule(every(workflow));
  expect(wrong(await backend.preflightSaved(workflow.id))).toEqual([]);
  expect(wrong(await backend.preflightSaved(workflow.id, { schedule: 's' }))).toEqual([
    'waits-for-approval',
  ]);
  await expect(backend.preflightSaved('gone')).rejects.toThrow('not there any more');
});
