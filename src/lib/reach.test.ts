import { describe, expect, it } from 'vitest';
import cases from '../test/reach.json';
import type { AgentProfile } from './agents';
import type { AlertChannel } from './alerts';
import type { McpServerConfig } from './integrations';
import { touchLabel } from './touch';
import type { Workflow } from './workflow';

/** The computer finds the same for a file that comes from somebody else, and
 * for a workflow that another AI may start (`crates/core/src/reach.rs`). */
describe('what a workflow can touch, as the computer sees it', () => {
  it.each(cases.map((one) => [one.about, one] as const))('%s', (_, one) => {
    const named = (
      list: Record<string, string | undefined> | undefined,
    ): { id: string; name: string | undefined }[] =>
      Object.entries(list ?? {}).map(([id, name]) => ({ id, name }));
    const label = touchLabel(one.workflow as unknown as Workflow, {
      profiles: (one.ais ?? []) as unknown as AgentProfile[],
      servers: named(one.apps) as unknown as McpServerConfig[],
      channels: named(one.services) as unknown as AlertChannel[],
      lookup: (id) =>
        (one.below as unknown as Record<string, Workflow> | undefined)?.[id],
    });
    // What may leave is a choice of the person here, never of the file.
    const { touches, keys } = label;
    expect({ touches, keys }).toEqual(one.reach);
  });
});
