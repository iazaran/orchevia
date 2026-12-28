import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { __setMockBackendForTests, type Backend } from '../lib/backend';
import { invoicesOf, ONLY_IN_APP } from '../lib/invoice-step';
import made from '../lib/mock-invoices.json';
import {
  createEmptyWorkflow,
  type NodeConfig,
  type NodeKind,
  type StoredNodeResult,
  type WorkflowDefaults,
  type WorkflowNode,
} from '../lib/workflow';
import { expectNoAxeViolations } from '../test/axe';
import { ConfirmHost } from './ConfirmDialog';
import { FileStepEditor } from './FileStepEditor';
import { RunInvoices } from './InvoiceResults';
import { WebStepEditor } from './PlainStepEditors';
import { StepPicker } from './StepPicker';

let backend: Backend;
beforeEach(() => {
  localStorage.clear();
  backend = __setMockBackendForTests();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function open(
  type: NodeKind,
  config: NodeConfig,
  defaults: WorkflowDefaults = { language: 'automatic' },
): { now: NodeConfig } {
  const stored = { now: config };
  const Editor = type === 'file' ? FileStepEditor : WebStepEditor;
  function Host(): React.JSX.Element {
    const [value, setValue] = useState(config);
    const step = (id: string, kind: NodeKind, own: NodeConfig): WorkflowNode => ({
      id,
      type: kind,
      label: id === 'orders' ? 'Read the orders' : 'This step',
      position: { x: 0, y: 0 },
      config: own,
    });
    const node = step('step', type, value);
    return (
      <Editor
        workflow={{
          ...createEmptyWorkflow('Bills'),
          defaults,
          id: 'wf',
          nodes: [step('orders', 'http', { http: { url: 'https://a.example' } }), node],
        }}
        node={node}
        onChange={(next) => {
          stored.now = next;
          setValue(next);
        }}
      />
    );
  }
  render(
    <>
      <main>
        <Host />
      </main>
      <ConfirmHost />
    </>,
  );
  return stored;
}

const paste = (label: string, text: string): void => {
  fireEvent.change(screen.getByLabelText(label), { target: { value: text } });
};

describe('reading and checking e-invoices', () => {
  it('stores only what differs from the start', async () => {
    const user = userEvent.setup();
    const stored = open('file', { file: { action: 'invoice', path: '' } });
    paste('The e-invoice, or a folder with e-invoices', '~/Bills');
    const rules = screen.getByLabelText('Which rules count');
    await user.selectOptions(rules, 'peppol');
    paste('Table with your earlier invoices (optional)', '~/Invoices.csv');
    await user.selectOptions(
      screen.getByLabelText('Compare with a result or input…'),
      '{{node.orders.output}}',
    );
    expect(stored.now.file).toEqual({
      action: 'invoice',
      path: '~/Bills',
      text: '{{node.orders.output}}',
      invoice: { rules: 'peppol', earlier: '~/Invoices.csv' },
    });
    await user.selectOptions(rules, 'auto');
    paste('Table with your earlier invoices (optional)', '');
    expect(stored.now.file?.invoice).toBeUndefined();
    // Another action has no use for these settings.
    await user.selectOptions(rules, 'peppol');
    await user.selectOptions(screen.getByLabelText('What to do'), 'read');
    expect(stored.now.file?.invoice).toBeUndefined();
    await expectNoAxeViolations();
  });

  it('shows at once what it reads, and says that the preview has an example', async () => {
    const user = userEvent.setup();
    open('file', { file: { action: 'invoice', path: '~/Bills' } });
    await user.click(screen.getByText('Try it with an e-invoice'));
    expect(screen.getByText(ONLY_IN_APP)).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Read the example' }));
    const list = await screen.findByRole('list', { name: 'What the step reads' });
    const [first] = invoicesOf(made.read.result);
    const said = (name: string): string => String(first?.[name]);
    expect(within(list).getByText(new RegExp(said('supplier')))).toBeVisible();
    expect(
      within(list).getAllByText(`${said('amount')} ${said('currency')}`)[0],
    ).toBeVisible();
    await expectNoAxeViolations();
  });

  it('gives a chosen file to the app, and says when it cannot be read', async () => {
    const user = userEvent.setup();
    const read = vi
      .spyOn(backend, 'tryInvoice')
      .mockRejectedValue(new Error('This PDF carries no e-invoice.'));
    open('file', {
      file: { action: 'invoice', path: 'x', invoice: { rules: 'peppol' } },
    });
    await user.click(screen.getByText('Try it with an e-invoice'));
    const file = new File([new Uint8Array([60, 97, 47, 62])], 'a.pdf');
    await user.upload(screen.getByLabelText('E-invoice to try'), file);
    expect(await screen.findByText('This PDF carries no e-invoice.')).toBeVisible();
    expect(read).toHaveBeenCalledWith('a.pdf', '', 'PGEvPg==', 'peppol');
    // A larger one stays in the browser.
    const large = new File(['x'], 'b.pdf');
    Object.defineProperty(large, 'size', { value: 6_000_000 });
    await user.upload(screen.getByLabelText('E-invoice to try'), large);
    expect(await screen.findByText(/must be smaller than 5 MB/)).toBeVisible();
    expect(read).toHaveBeenCalledTimes(1);
  });
});

describe('making an e-invoice', () => {
  it('keeps the company in the step and shows an example', async () => {
    const user = userEvent.setup();
    const stored = open('file', {
      file: { action: 'makeInvoice', path: 'Invoice.xml', text: '' },
    });
    paste('The data of the invoice', '{{node.orders.output}}');
    await user.click(screen.getByText('Your company, the same on each invoice'));
    paste('Name of your company', 'Studio Vega');
    await user.selectOptions(screen.getByLabelText('Kind of e-invoice'), 'cii');
    expect(stored.now.file).toEqual({
      action: 'makeInvoice',
      path: 'Invoice.xml',
      text: '{{node.orders.output}}',
      invoice: { form: 'cii', own: { supplier: 'Studio Vega' } },
    });
    await user.click(screen.getByText('Try it with sample data'));
    const tried = vi.spyOn(backend, 'tryNewInvoice');
    await user.click(screen.getByRole('button', { name: 'Show an example' }));
    expect(await screen.findByText(made.made.title)).toBeVisible();
    expect(tried.mock.lastCall?.[2]).toBe(true);
    // The example does not end up in the step.
    expect(stored.now.file?.invoice?.own).toEqual({ supplier: 'Studio Vega' });
    await expectNoAxeViolations();
  });

  it('tries a workflow from before with the names that it reads in a run', async () => {
    const user = userEvent.setup();
    const file = { action: 'makeInvoice', path: 'Invoice.xml', text: '' } as const;
    open('file', { file }, {});
    const tried = vi.spyOn(backend, 'tryNewInvoice');
    await user.click(screen.getByText('Try it with sample data'));
    await user.click(screen.getByRole('button', { name: 'Show an example' }));
    expect(await screen.findByText(made.made.title)).toBeVisible();
    expect(tried.mock.lastCall?.[2]).toBe(false);
  });
});

describe('sending an e-invoice', () => {
  it('asks for the file, fills in the rest and never sends to try it', async () => {
    const user = userEvent.setup();
    const stored = open('http', {});
    await user.click(screen.getByRole('button', { name: 'Find a service by name' }));
    paste('Which service?', 'Peppyrus');
    await user.click(await screen.findByRole('button', { name: /^Peppyrus/ }));
    await user.click(await screen.findByRole('button', { name: /Send an e-invoice/ }));
    await screen.findByLabelText('The e-invoice to send');
    paste('The e-invoice to send', '~/Invoices/2027-001.xml');
    await waitFor(() => expect(stored.now.http?.invoice).toBe('~/Invoices/2027-001.xml'));
    const body = stored.now.http?.body;
    if (body?.type !== 'json') throw new Error('no JSON');
    expect(JSON.parse(body.text)).toMatchObject({
      sender: '{{invoice.sender}}',
      fileContent: '{{invoice.base64}}',
    });
    expect(screen.getByText(/^Filled in from the e-invoice:/)).toBeVisible();
    const tryIt = screen.getByRole('button', { name: 'Try it now' });
    expect(tryIt).toBeDisabled();
    await expectNoAxeViolations();
  });

  it('takes the e-invoice that the step before made', async () => {
    const user = userEvent.setup();
    const added = vi.fn();
    const make = {
      id: 'make',
      type: 'file' as const,
      label: 'Make it',
      position: { x: 0, y: 200 },
      config: { file: { action: 'makeInvoice' as const, path: 'a.xml', text: 'x' } },
    };
    render(
      <StepPicker
        workflow={{
          ...createEmptyWorkflow('Bills'),
          nodes: [
            { id: 'start', type: 'start', position: { x: 0, y: 0 }, config: {} },
            make,
          ],
          edges: [{ id: 'e', source: 'start', target: 'make' }],
        }}
        start={{ nodeId: 'make' }}
        profileId={null}
        onAdd={added}
        onClose={vi.fn()}
      />,
    );
    await user.click(screen.getByRole('button', { name: /^Send an e-invoice/ }));
    expect(await screen.findByLabelText('Which service?')).toHaveValue('Peppol');
    await user.click(await screen.findByRole('button', { name: /^Peppyrus/ }));
    await user.click(await screen.findByRole('button', { name: /Send an e-invoice/ }));
    await waitFor(() => expect(added).toHaveBeenCalled());
    const [step] = added.mock.calls[0] as [{ config: NodeConfig }];
    expect(step.config.http?.invoice).toBe('{{node.make.output}}');
  });

  it('keeps its options open when the only one set is taken away', async () => {
    const user = userEvent.setup();
    open('http', {
      http: {
        url: 'https://api.example.com/send',
        method: 'get',
        auth: { type: 'bearer', key: 'Shop' },
      },
    });
    const options = screen.getByText('Sign in and more options').closest('details');
    expect(options).toHaveAttribute('open');
    await user.selectOptions(screen.getByLabelText('Sign in'), 'Not needed');
    expect(options).toHaveAttribute('open');
  });

  it('can be switched on for a service of your own', async () => {
    const user = userEvent.setup();
    const stored = open('http', {
      http: {
        url: 'https://api.example.com/send',
        method: 'post',
        body: { type: 'json', text: '{}' },
      },
    });
    expect(screen.queryByLabelText('The e-invoice to send')).toBeNull();
    await user.click(screen.getByText('Sign in and more options'));
    await user.click(screen.getByLabelText(/^This is about an e-invoice/));
    paste('The e-invoice to send', 'a.xml');
    expect(stored.now.http?.invoice).toBe('a.xml');
    await user.click(screen.getByLabelText(/^This is about an e-invoice/));
    expect(stored.now.http).not.toHaveProperty('invoice');
  });
});

describe('the page of a run', () => {
  const row = (id: number, about: unknown, stdout = '{}'): StoredNodeResult => ({
    id,
    runId: 'r',
    nodeId: 'check',
    attempt: 1,
    status: 'succeeded',
    stdout,
    stderr: '',
    structuredJson: JSON.stringify(about),
    startedAt: '2026-12-24T10:00:00Z',
    finishedAt: '2026-12-24T10:00:01Z',
  });

  it('says in plain words what was found, the ones to look at first', async () => {
    const result = {
      invoices: [
        { source: 'a.xml', result: 'good', supplier: 'Molen', number: '1' },
        {
          source: 'b.xml',
          result: 'wrong',
          supplier: 'متجر',
          number: '2',
          amount: '12.00',
          currency: 'EUR',
          toCheck: ['The total does not fit (BR-CO-15).'],
        },
      ],
    };
    const told = { summary: '2 files: 1 is good, 1 is wrong.', details: '' };
    const { container } = render(
      <main>
        <RunInvoices
          results={[
            row(1, { invoicesChecked: { summary: 'Older' } }),
            row(2, { invoicesChecked: told }, JSON.stringify(result)),
            row(3, { somethingElse: true }),
          ]}
        />
      </main>,
    );
    await userEvent.setup().click(screen.getByText(told.summary));
    const cards = within(screen.getByRole('list', { name: 'E-invoices of this run' }));
    expect(cards.getByText('متجر, 2')).toBeVisible();
    expect(cards.getByText('The total does not fit (BR-CO-15).')).toBeVisible();
    const text = container.textContent;
    expect(text.indexOf('متجر')).toBeLessThan(text.indexOf('Molen'));
    expect(screen.queryByText('Older')).toBeNull();
    await expectNoAxeViolations();
  });

  it('shows nothing for a run without e-invoices', () => {
    const { container } = render(<RunInvoices results={[row(1, null)]} />);
    expect(container).toBeEmptyDOMElement();
  });
});
