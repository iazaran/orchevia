import { describe, expect, it } from 'vitest';
import { builtinTemplates } from './templates';
import { secretIn, secretProblem } from './template-secrets';
import shared from '../test/template-secrets.json';

describe('passwords and keys in a template', () => {
  it.each(shared.cases)('$in → $found', ({ in: part, found }) => {
    expect(secretIn(part) ?? null).toBe(found);
  });

  it('finds nothing in the built-in ones', () => {
    for (const template of builtinTemplates())
      expect(secretProblem(template), template.id).toBeNull();
  });

  it('names the step and shows only how the key begins', () => {
    const template = structuredClone(builtinTemplates()[0]);
    const node = template?.workflow.nodes[1];
    if (template === undefined || node === undefined) throw new Error('fixture');
    node.label = 'Get the news';
    node.config.message = 'Use ghp_0123456789abcdefghij';
    expect(secretProblem(template)).toBe(
      'The step “Get the news” has something in it that looks like a password or a key: “ghp_…”. Take it out. A step can use a saved key instead.',
    );
    delete node.config.message;
    template.description = 'The password is hunter22.';
    expect(secretProblem(template)).toMatch(/^The template has .* “h…”\./);
  });
});
