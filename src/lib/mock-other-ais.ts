/**
 * Which workflows other AIs may start, in the browser copy (twin of
 * `other_ais.rs`). Nothing starts them here: there is no command line.
 */
import type { AiTool, OtherAis } from './other-ais';
import { isDeed, MOST_PER_DAY } from './other-ais';
import { ownPrivacy, stricter, type Privacy } from './private-mode';
import { nestedBelow } from './nested';
import { originsOfAi, scriptProblem } from './outside';
import { stepLabel } from './run-report';
import { touchLabel, type Touch, type TouchNames } from './touch';
import type { StoredWorkflow, Workflow } from './workflow';

const SWITCHED = 'otherAis.tools';
const PER_DAY = 'otherAis.perDay';
const AGAIN = 'To allow it again, open Settings, Apps, and switch it on there.';

interface Switched {
  tool: string;
  namedFor: string;
  touches: Touch[];
}

export interface OtherAisHost {
  settings: Map<string, string>;
  workflows: () => StoredWorkflow[];
  names: () => Promise<TouchNames>;
  privacy: () => Privacy;
  tell: (title: string, body: string) => void;
  persist: () => void;
}

const PLAIN: Readonly<Record<string, string>> = {
  ß: 'ss',
  æ: 'ae',
  œ: 'oe',
  ø: 'o',
  đ: 'd',
  ð: 'd',
  ł: 'l',
  þ: 'th',
  ı: 'i',
  ħ: 'h',
};

/** Plain letters, digits and `_`, as `tool_name` in Rust. Only what is added
 * to a name that is taken is another one here. */
export function toolName(name: string, id: string, taken: readonly string[]): string {
  const letters = name
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[ßæœøđðłþıħ]/g, (letter) => PLAIN[letter] ?? '');
  const plain = letters
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_/, '')
    .slice(0, 40)
    .replace(/_$/, '');
  const tool = /^[a-z]/.test(plain)
    ? plain
    : `workflow_${plain}`.replace(/_$/, '').slice(0, 40);
  const lost = /[^\P{L}a-z]|[^\P{N}0-9]/u.test(letters);
  if (!lost && !taken.includes(tool)) return tool;
  let sum = 0;
  for (const letter of id) sum = (sum * 31 + (letter.codePointAt(0) ?? 0)) % 0xffff;
  const end = sum.toString(16).padStart(4, '0');
  return `${tool.slice(0, 35).replace(/_$/, '')}_${end}`;
}

/** Another name of an app or a service is no change of the workflow. */
const byId = (names: TouchNames): TouchNames => ({
  ...names,
  servers: (names.servers ?? []).map((one) => ({ ...one, name: one.id })),
  channels: (names.channels ?? []).map((one) => ({ ...one, name: one.id })),
});

const deeds = (workflow: Workflow, names: TouchNames): Touch[] =>
  touchLabel(workflow, byId(names)).touches.filter(isDeed);

/** What the workflow does now that the person did not agree to. */
function grown(
  now: readonly Touch[],
  agreed: readonly Touch[],
  names: TouchNames,
): string[] {
  const known = (place: string): string =>
    [...(names.servers ?? []), ...(names.channels ?? [])].find(({ id }) => id === place)
      ?.name ?? place;
  const more: string[] = [];
  for (const touch of now)
    for (const place of touch.where.length === 0 ? [''] : touch.where) {
      const before = agreed.find(
        (one) =>
          one.group === touch.group &&
          one.what === touch.what &&
          (place === '' || one.where.includes(place)),
      );
      const deed = `${touch.what} ${known(place)}`.trim();
      if (before === undefined) more.push(deed);
      else if (before.asks && !touch.asks)
        more.push(`${deed}, without your yes before it`);
    }
  return more;
}

export class MockOtherAis {
  constructor(private readonly host: OtherAisHost) {}

  private switched(): Record<string, Switched> {
    return JSON.parse(this.host.settings.get(SWITCHED) ?? '{}') as Record<
      string,
      Switched
    >;
  }

  private keep(switched: Record<string, Switched>): void {
    this.host.settings.set(SWITCHED, JSON.stringify(switched));
    this.host.persist();
  }

  private lookup = (id: string): Workflow | undefined =>
    this.host.workflows().find((one) => one.id === id)?.definition;

  private privacyOf(workflow: Workflow): Privacy {
    const forAll = this.host.privacy();
    return [...nestedBelow(workflow, this.lookup).values()].reduce(
      (all, one) => stricter(all, ownPrivacy(one) ?? forAll),
      ownPrivacy(workflow) ?? forAll,
    );
  }

  private whyNot(workflow: Workflow): string | undefined {
    if (this.privacyOf(workflow).mayLeave === 'local')
      return 'Nothing of this workflow may leave this computer, and its result would go to the other AI. Change that in the settings of the workflow first.';
    const given = (workflow.inputs ?? []).map(({ name }) => name);
    const origins = originsOfAi(workflow, given);
    const step = workflow.nodes.find((node) => scriptProblem(node, origins) !== null);
    return step === undefined
      ? undefined
      : `The step “${stepLabel(step.id, step.label)}” puts an answer from the start into a script, where it could run as a command. Another AI could write anything there. Put the answer after the script, as an argument of its own.`;
  }

  /** Switch off what can do more by now, and say why. */
  async settle(): Promise<void> {
    const switched = this.switched();
    if (Object.keys(switched).length === 0) return;
    const names = await this.host.names();
    let changed = false;
    for (const [id, one] of Object.entries(switched)) {
      const workflow = this.lookup(id);
      if (workflow === undefined) {
        Reflect.deleteProperty(switched, id);
        changed = true;
        continue;
      }
      const more = grown(deeds(workflow, names), one.touches, names);
      const reason =
        this.whyNot(workflow) ??
        (more.length === 0
          ? undefined
          : `The workflow changed. New since you allowed it: ${more.join('; ')}.`);
      if (reason !== undefined) {
        Reflect.deleteProperty(switched, id);
        changed = true;
        this.host.tell(
          `Other AIs can no longer start “${workflow.name}”`,
          `${reason} ${AGAIN}`,
        );
      } else if (workflow.name !== one.namedFor) {
        one.tool = this.freeName(workflow, switched);
        one.namedFor = workflow.name;
        changed = true;
      }
    }
    if (changed) this.keep(switched);
  }

  private freeName(workflow: Workflow, switched: Record<string, Switched>): string {
    const others = Object.entries(switched).filter(([id]) => id !== workflow.id);
    return toolName(workflow.name, workflow.id, [
      'orchevia_run_status',
      ...others.map(([, { tool }]) => tool),
    ]);
  }

  async overview(): Promise<OtherAis> {
    await this.settle();
    const switched = this.switched();
    const names = await this.host.names();
    const tools = this.host.workflows().map(({ id, definition }): AiTool => {
      const { touches, keys } = touchLabel(definition, names);
      const whyNot = this.whyNot(definition);
      const tool = switched[id]?.tool;
      return {
        workflowId: id,
        on: tool !== undefined,
        ...(tool !== undefined && { tool }),
        reach: { touches, keys },
        ...(whyNot !== undefined && { whyNot }),
        hides: this.privacyOf(definition).mayLeave === 'hide',
      };
    });
    return {
      tools,
      perDay: Number(this.host.settings.get(PER_DAY) ?? 20),
      today: 0,
      program: { path: '/usr/bin/orchevia', system: 'linux' },
    };
  }

  async switch(workflowId: string, on: boolean): Promise<OtherAis> {
    const switched = this.switched();
    if (on) {
      const workflow = this.lookup(workflowId);
      if (workflow === undefined)
        throw new Error('This workflow is no longer in Orchevia.');
      const problem = this.whyNot(workflow);
      if (problem !== undefined) throw new Error(problem);
      switched[workflowId] = {
        tool: switched[workflowId]?.tool ?? this.freeName(workflow, switched),
        namedFor: switched[workflowId]?.namedFor ?? workflow.name,
        touches: deeds(workflow, await this.host.names()),
      };
    } else Reflect.deleteProperty(switched, workflowId);
    this.keep(switched);
    return this.overview();
  }

  async setPerDay(times: number): Promise<OtherAis> {
    if (!Number.isInteger(times) || times < 1 || times > MOST_PER_DAY)
      throw new Error(`Enter a number from 1 to ${String(MOST_PER_DAY)}.`);
    this.host.settings.set(PER_DAY, String(times));
    this.host.persist();
    return this.overview();
  }
}
