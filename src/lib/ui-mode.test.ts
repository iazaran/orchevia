import { beforeEach, describe, expect, it } from 'vitest';
import { beginUiMode, setUiMode, setWorkflowLook, uiMode, workflowLook } from './ui-mode';

describe('simple and advanced', () => {
  beforeEach(() => localStorage.clear());

  it('begins simple for a new person and leaves the known view to others', () => {
    beginUiMode(false);
    expect(uiMode()).toBe('simple');
    expect(workflowLook()).toBe('steps');
    localStorage.clear();
    beginUiMode(true);
    expect(uiMode()).toBe('advanced');
    expect(workflowLook()).toBe('map');
  });

  it('keeps the choice when workflows are added later', () => {
    beginUiMode(false);
    beginUiMode(true);
    expect(uiMode()).toBe('simple');
    setUiMode('advanced');
    beginUiMode(false);
    expect(uiMode()).toBe('advanced');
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
