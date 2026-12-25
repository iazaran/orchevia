import { afterEach, expect, it } from 'vitest';
import templates from './builtin-templates.json';
import { setLanguage, shown } from './language';
import { stepDetail } from './step-detail';
import type { Workflow } from './workflow';

const all = templates as unknown as { workflow: Workflow }[];

afterEach(async () => {
  await setLanguage('en');
});

// The words of a step's own kind. The others show what a person wrote.
const OF_THE_APP = ['condition', 'data', 'file', 'http', 'wait', 'workflow'];

it.each(['de', 'es', 'fr', 'nl'] as const)(
  'shows what every step of a template does in the language of the app: %s',
  async (language) => {
    await setLanguage(language);
    const english = new Set<string>();
    const names = new Set<string>();
    for (const { workflow } of all)
      for (const node of workflow.nodes) {
        const text = stepDetail(workflow, node, []);
        if (!OF_THE_APP.includes(node.type) || text === '') continue;
        const here = shown(text);
        // A condition puts its words together in the language itself.
        if (here === text && node.type !== 'condition') english.add(text);
        // The names of steps stay as they are.
        for (const { label = '' } of workflow.nodes)
          if (label !== '' && text.includes(`“${label}”`) && !here.includes(label))
            names.add(`${label}: ${here}`);
        if (node.type === 'condition')
          for (const [name] of text.matchAll(/“[^“”]+”/g))
            if (!here.includes(name)) names.add(`${name}: ${here}`);
      }
    expect([...english, ...names]).toEqual([]);
  },
);

it('keeps the names of steps in a condition as they are', async () => {
  await setLanguage('de');
  const lines = all.flatMap(({ workflow }) =>
    workflow.nodes
      .filter((node) => node.type === 'condition')
      .map((node) => stepDetail(workflow, node, [])),
  );
  expect(lines).toContain('Ergebnis von “Only what is new” ist nicht “[]”');
});
