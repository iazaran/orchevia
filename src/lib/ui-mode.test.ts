import { beforeEach, describe, expect, it, vi } from 'vitest';
import { beginUiMode, setUiMode, setWorkflowLook, uiMode, workflowLook } from './ui-mode';

const SAMPLE = { id: 'wf-sample', createdAt: 'day 1', updatedAt: 'day 1' };
const OWN = { id: 'wf-1', createdAt: 'day 1', updatedAt: 'day 1' };

describe('simple and advanced', () => {
  beforeEach(() => localStorage.clear());

  it('begins simple for a new person and leaves the known view to others', () => {
    beginUiMode([], 0);
    expect(uiMode()).toBe('simple');
    expect(workflowLook()).toBe('steps');
    localStorage.clear();
    beginUiMode([SAMPLE, OWN], 0);
    expect(uiMode()).toBe('advanced');
    expect(workflowLook()).toBe('map');
  });

  it('does not count the sample that Orchevia adds itself', () => {
    beginUiMode([SAMPLE], 0);
    expect(uiMode()).toBe('simple');
    // Changed or run, somebody works with it.
    localStorage.clear();
    beginUiMode([{ ...SAMPLE, updatedAt: 'day 2' }], 0);
    expect(uiMode()).toBe('advanced');
    localStorage.clear();
    beginUiMode([SAMPLE], 1);
    expect(uiMode()).toBe('advanced');
  });

  it('keeps the choice when workflows are added later', () => {
    beginUiMode([], 0);
    beginUiMode([OWN], 3);
    expect(uiMode()).toBe('simple');
    setUiMode('advanced');
    beginUiMode([], 0);
    expect(uiMode()).toBe('advanced');
  });

  it('still switches views and workflow layouts in a browser that blocks saving', () => {
    setUiMode('advanced');
    setWorkflowLook('map');
    const blocked = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('Storage full');
    });
    try {
      setUiMode('simple');
      setWorkflowLook('steps');
      beginUiMode([OWN], 3);
      expect(uiMode()).toBe('simple');
      expect(workflowLook()).toBe('steps');
    } finally {
      blocked.mockRestore();
      setUiMode('advanced');
      setWorkflowLook('map');
    }
    localStorage.clear();
    beginUiMode([], 0);
    expect(uiMode()).toBe('simple');
    expect(workflowLook()).toBe('steps');
  });

  it('remembers steps or map apart from the mode', () => {
    setUiMode('simple');
    setWorkflowLook('map');
    expect(workflowLook()).toBe('map');
    setUiMode('advanced');
    setWorkflowLook('steps');
    expect(workflowLook()).toBe('steps');
  });
});
