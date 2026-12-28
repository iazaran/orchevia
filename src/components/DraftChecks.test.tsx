import { act, render, screen, waitFor } from '@testing-library/react';
import { it, expect, vi } from 'vitest';
import { __setMockBackendForTests } from '../lib/backend';
import { createEmptyWorkflow } from '../lib/workflow';
import type { GenerationPreview } from '../lib/generation';
import { useAppStore } from '../store';
import { createDefaultProfile } from '../lib/agents';
import { largeDraft } from '../test/large-draft';
import { DraftChecks } from './DraftChecks';

const preview: GenerationPreview = {
  workflow: createEmptyWorkflow('Report'),
  generationId: 'a',
  proposalName: 'report',
  explanation: '',
  blocking: [],
  setupNeeded: [],
  unavailable: [],
  issues: [],
  riskLabels: [],
  riskyNodes: [],
  repairs: [],
  unmappedRoles: [],
};

it('drops stale resource replies, reports missing files and flags old exports', async () => {
  const backend = __setMockBackendForTests();
  let deliver: () => void = () => {};
  const check = vi
    .spyOn(backend, 'checkDraftResources')
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          deliver = () => resolve(['found']);
        }),
    )
    .mockResolvedValueOnce(['missing'])
    .mockResolvedValue(['found']);
  const first = preview.workflow.nodes[0]?.id ?? '';
  const draft = (name: string): GenerationPreview => ({
    ...preview,
    dependencies: { [first]: { requiresFiles: [name] } },
  });
  const { rerender } = render(
    <DraftChecks preview={draft('source.md')} repoDir="/repo" />,
  );
  expect(screen.getByRole('status')).toHaveTextContent('Looking at what it needs…');
  rerender(<DraftChecks preview={draft('report.md')} repoDir="/repo" />);
  await screen.findByText(/^Before it starts by itself: \d+ points? to look at$/);
  await act(async () => {
    deliver();
    await Promise.resolve();
  });
  expect(
    screen.getByText(/^Before it starts by itself: \d+ points? to look at$/),
  ).toBeVisible();
  expect(
    screen.getAllByText(/the file report.md · it is missing/).length,
  ).toBeGreaterThan(0);
  rerender(<DraftChecks preview={draft('old-export.json')} repoDir="/repo" />);
  await waitFor(() =>
    expect(
      screen.getAllByText(/old-export.json · it is there.*an old copy/).length,
    ).toBeGreaterThan(0),
  );
  expect(
    screen.getByText(/^Before it starts by itself: \d+ points? to look at$/),
  ).toBeVisible();
  rerender(<DraftChecks preview={draft('ready.md')} repoDir="/repo" />);
  expect(
    await screen.findByText('Nothing stands in the way of a start by itself'),
  ).toBeVisible();
  expect(check).toHaveBeenCalledTimes(4);
});

it('lists example routes with the way each one ends', async () => {
  const backend = __setMockBackendForTests();
  vi.spyOn(backend, 'checkDraftResources').mockResolvedValue(['missing']);
  const steps = createEmptyWorkflow('Build');
  steps.nodes.push({
    id: 'build',
    type: 'command',
    label: 'Build',
    config: { executable: 'make' },
    position: { x: 0, y: 0 },
  });
  const [begin, end] = [
    steps.nodes.find((n) => n.type === 'start')!.id,
    steps.nodes.find((n) => n.type === 'end')!.id,
  ];
  steps.edges = [
    { id: 'a', source: begin, target: 'build', label: 'success' },
    { id: 'b', source: 'build', target: end, label: 'success' },
  ];
  render(<DraftChecks preview={{ ...preview, workflow: steps }} repoDir="/repo" />);
  await screen.findByText(/^Before it starts by itself: \d+ points? to look at$/);
  const routes = screen.getByText('Examples of what can happen').closest('details')!;
  expect(routes).toHaveTextContent('Every step works. The run reaches End.Build → End');
  expect(routes).toHaveTextContent('“Build” fails. The run stops there as failed.Build');
});

it('asks once for a program, and names all steps that need it in one line', async () => {
  const backend = __setMockBackendForTests();
  const check = vi
    .spyOn(backend, 'checkDraftResources')
    .mockImplementation((_, all) =>
      Promise.resolve(all.map(({ name }) => (name === 'jq' ? 'missing' : 'found'))),
    );
  const [first, second] = [createDefaultProfile('claude'), createDefaultProfile('codex')];
  useAppStore.setState({ profiles: [first, second] });
  render(<DraftChecks preview={largeDraft(first.id, second.id)} repoDir="/repo" />);
  await screen.findByText(/^Before it starts by itself: \d+ points to look at$/);
  const asked = check.mock.calls[0]?.[1].map(({ name }) => name) ?? [];
  expect(new Set(asked).size).toBe(asked.length);
  const line =
    '“Read the ticket”, “Wait for the review bot” and “Move the ticket to In review” need jq · it is missing · found in the text of the step';
  // Once with what to look at, and once in the list of all.
  expect(screen.getAllByText(line)).toHaveLength(2);
  expect(screen.getAllByText(/ needs? gh /)).toHaveLength(1);
});
