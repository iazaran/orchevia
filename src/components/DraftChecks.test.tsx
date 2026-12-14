import { act, render, screen, waitFor } from '@testing-library/react';
import { it, expect, vi } from 'vitest';
import { __setMockBackendForTests } from '../lib/backend';
import { createEmptyWorkflow } from '../lib/workflow';
import type { GenerationPreview } from '../lib/generation';
import { DraftChecks } from './DraftChecks';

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
  const first = preview.workflow.nodes[0]?.id ?? '';
  const draft = (name: string): GenerationPreview => ({
    ...preview,
    dependencies: { [first]: { requiresFiles: [name] } },
  });
  const { rerender } = render(
    <DraftChecks preview={draft('source.md')} repoDir="/repo" />,
  );
  expect(screen.getByText(/Checking prerequisites/)).toBeVisible();
  rerender(<DraftChecks preview={draft('report.md')} repoDir="/repo" />);
  await screen.findByText('Not ready for unattended use');
  await act(async () => {
    deliver();
    await Promise.resolve();
  });
  expect(screen.getByText('Not ready for unattended use')).toBeVisible();
  expect(screen.getAllByText(/report.md · missing/).length).toBeGreaterThan(0);
  rerender(<DraftChecks preview={draft('old-export.json')} repoDir="/repo" />);
  await waitFor(() =>
    expect(
      screen.getAllByText(/old-export.json · found.*current/).length,
    ).toBeGreaterThan(0),
  );
  expect(screen.getByText('Not ready for unattended use')).toBeVisible();
  rerender(<DraftChecks preview={draft('ready.md')} repoDir="/repo" />);
  expect(await screen.findByText('Unattended checks passed')).toBeVisible();
  expect(check).toHaveBeenCalledTimes(4);
});
