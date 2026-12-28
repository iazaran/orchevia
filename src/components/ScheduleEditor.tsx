import { useEffect, useMemo, useRef, useState } from 'react';
import { locale, shown } from '../lib/language';
import { getBackend } from '../lib/backend';
import { errorMessage } from '../lib/errors';
import { nestedBelow } from '../lib/nested';
import { clockText, DAY_NAMES } from '../lib/schedule-text';
import { ownTimeZone } from '../lib/time-zones';
import { useSimple } from '../lib/ui-mode';
import {
  validTimezone,
  weeklyKind,
  weeklyTimes,
  WEEKDAYS,
  type WeekdayDto,
  type WeeklyTimes,
} from '../lib/schedule-times';
import {
  fromLocalInputValue,
  newScheduleId,
  automationTriggerInputs,
  resolveAutomationInputs,
  scheduleKindProblem,
  scheduleTrustError,
  toLocalInputValue,
  type Schedule,
  type ScheduleKind,
} from '../lib/scheduler';
import { pathInputProblem, sameContent, shownName, type Workflow } from '../lib/workflow';
import { useAppStore } from '../store';
import {
  AutomationInputs,
  useNestedRisks,
  withApproval,
  withOverrides,
} from './AutomationForm';
import { FormError, useSubmitValidation } from './FormValidation';
import { Segmented } from './Segmented';
import { TimeZoneField } from './TimeZoneField';
import { StartCheck } from './Preflight';
import { TouchDetails } from './TouchLabel';
import { useUnsaved } from './useUnsaved';

const CONSENT = 'It may do this without asking me each time';

/** On from the start. A computer that was off at that time catches up once. */
export function emptySchedule(workflow: { id: string; name: string }): Schedule {
  return {
    id: newScheduleId('sched'),
    name: workflow.name,
    workflowId: workflow.id,
    kind: { kind: 'daily', hour: 8, minute: 0 },
    timezone: ownTimeZone(),
    enabled: true,
    trusted: false,
    missedPolicy: 'runOnce',
  };
}

export function ScheduleEditor({
  initial,
  isNew,
  onCancel,
  onSave,
}: {
  initial: Schedule;
  isNew: boolean;
  onCancel: () => void;
  onSave: (schedule: Schedule) => Promise<void>;
}): React.JSX.Element {
  const workflows = useAppStore((s) => s.workflows);
  const profiles = useAppStore((s) => s.profiles);
  const [form, setForm] = useState<Schedule>({ ...initial });
  useUnsaved(!sameContent(form, initial));
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const set = (patch: Partial<Schedule>): void => {
    setSaveError(null);
    setForm((f) => ({ ...f, ...patch }));
  };
  const stored = workflows.find((item) => item.id === form.workflowId);
  const workflow = stored?.definition;
  const nested = useNestedRisks(workflow);
  // More than reading needs a clear yes.
  const asksTrust = useMemo(() => {
    if (workflow === undefined) return false;
    const lookup = (id: string): Workflow | undefined =>
      workflows.find((w) => w.id === id)?.definition;
    const below = nestedBelow(workflow, lookup).values();
    return scheduleTrustError(workflow, profiles, false, below) !== null;
  }, [workflow, workflows, profiles]);
  const validation = useSubmitValidation(formProblems(form, workflow, asksTrust));

  const changeWorkflow = (id: string): void => {
    const next = workflows.find((w) => w.id === id);
    set({
      workflowId: id,
      inputs: {},
      // The yes was for another workflow.
      trusted: false,
      ...(next !== undefined && form.name === stored?.name ? { name: next.name } : {}),
    });
  };
  const changeKind = (kind: ScheduleKind): void => {
    // A single date is an exact moment, so no other zone may stay behind it.
    const was = form.kind.kind === 'oneTime';
    const once = kind.kind === 'oneTime';
    set({ kind, ...(was !== once && { timezone: once ? 'local' : ownTimeZone() }) });
  };
  const save = (): void => {
    setSaving(true);
    setSaveError(null);
    onSave(withApproval(withOverrides(form, workflow), nested.risks)).catch(
      (err: unknown) => {
        setSaveError(errorMessage(err));
        setSaving(false);
      },
    );
  };

  return (
    <>
      <h3 className="modal-title">{isNew ? 'New schedule' : 'Schedule'}</h3>
      <div className="modal-body">
        <KindEditor kind={form.kind} onChange={changeKind} />
        <NextStarts kind={form.kind} timezone={form.timezone} />
        <div className="automation-fields">
          <div className="field">
            <label className="field-label" htmlFor="sched-wf">
              Workflow to run
            </label>
            <select
              id="sched-wf"
              className="input"
              value={form.workflowId}
              onChange={(e) => changeWorkflow(e.target.value)}
            >
              {workflows.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label className="field-label" htmlFor="sched-name">
              Name
            </label>
            <input
              id="sched-name"
              className="input"
              aria-required
              value={form.name}
              onChange={(e) => set({ name: e.target.value })}
            />
          </div>
        </div>
        {workflow !== undefined && (
          <AutomationInputs
            key={form.workflowId}
            form={form}
            workflow={workflow}
            onChange={(inputs) =>
              setForm((current) =>
                current.workflowId === form.workflowId ? { ...current, inputs } : current,
              )
            }
          />
        )}
        <div className="automation-fields">
          <div className="field">
            <label className="field-label" htmlFor="sched-missed">
              If the computer was off at that time
            </label>
            <select
              id="sched-missed"
              className="input"
              value={form.missedPolicy}
              onChange={(e) =>
                set({ missedPolicy: e.target.value === 'runOnce' ? 'runOnce' : 'skip' })
              }
            >
              <option value="runOnce">Start once when it is on again</option>
              <option value="skip">Wait for the next time</option>
            </select>
          </div>
          {/* A single date is an exact moment, typed in the time of this device. */}
          {form.kind.kind !== 'oneTime' && (
            <TimeZoneField
              id="sched-tz"
              value={form.timezone}
              onChange={(timezone) => set({ timezone })}
            />
          )}
        </div>
        {workflow !== undefined && (
          <StartCheck
            workflow={workflow}
            by={{
              kind: 'schedule',
              schedule: withApproval(withOverrides(form, workflow), nested.risks),
            }}
            inForm
            unsaved={JSON.stringify(form) !== JSON.stringify(initial)}
            onLeave={onCancel}
          />
        )}
        {workflow !== undefined && <TouchDetails workflow={workflow} open />}
        {nested.notice}
        <div className="watch-checks">
          {asksTrust && (
            <label className="check-row">
              <input
                type="checkbox"
                aria-required={form.enabled}
                checked={form.trusted}
                onChange={(e) => set({ trusted: e.target.checked })}
              />
              {CONSENT}
            </label>
          )}
          <label className="check-row">
            <input
              type="checkbox"
              checked={form.enabled}
              onChange={(e) => set({ enabled: e.target.checked })}
            />
            On: the workflow starts by itself
          </label>
        </div>
      </div>
      <div className="modal-footer">
        <FormError error={validation.error ?? saveError} />
        <button className="btn btn-ghost" onClick={onCancel} disabled={saving}>
          Cancel
        </button>
        <button
          className="btn btn-primary"
          disabled={nested.waiting || saving}
          onClick={(e) =>
            validation.attempt(save, e.currentTarget.closest('.modal-card'))
          }
        >
          {saving ? 'Saving…' : 'Save schedule'}
        </button>
      </div>
    </>
  );
}

function formProblems(
  form: Schedule,
  workflow: Workflow | undefined,
  asksTrust: boolean,
): string[] {
  if (workflow === undefined) return ['Choose the workflow to run.'];
  if (form.name.trim() === '') return ['Give the schedule a name.'];
  if (!validTimezone(form.timezone))
    return ['Pick a time zone from the list, or type a city such as Brussels.'];
  if (form.kind.kind === 'interval' && scheduleKindProblem(form.kind) !== null)
    return ['Type how often it starts, from every minute to every 30 days.'];
  const problem = scheduleKindProblem(form.kind);
  if (problem !== null) return [problem];
  const path = pathInputProblem(workflow, withOverrides(form, workflow).inputs ?? {});
  if (path !== null) return [path];
  if (!form.enabled) return [];
  const given = withOverrides(form, workflow).inputs ?? {};
  const fromStart = automationTriggerInputs(workflow, form);
  const missing = workflow.inputs?.find(
    (input) =>
      input.required &&
      !Object.hasOwn(fromStart, input.name) &&
      // A name such as `constructor` is on every object.
      (
        (Object.hasOwn(given, input.name) ? given[input.name] : input.default) ?? ''
      ).trim() === '',
  );
  if (missing !== undefined) return [`“${shownName(missing)}” needs an answer.`];
  try {
    resolveAutomationInputs(workflow, form);
  } catch (err) {
    return [errorMessage(err)];
  }
  return asksTrust && !form.trusted
    ? [`Tick “${CONSENT}”, or switch the schedule off.`]
    : [];
}

/** The next three starts, in the time of this device (the core answers in UTC). */
function NextStarts({
  kind,
  timezone,
}: {
  kind: ScheduleKind;
  timezone: string;
}): React.JSX.Element | null {
  const key = JSON.stringify([kind, timezone]);
  const [found, setFound] = useState<{ key: string; slots: string[] } | null>(null);
  const skip =
    kind.kind === 'oneTime' ||
    !validTimezone(timezone) ||
    scheduleKindProblem(kind) !== null;
  useEffect(() => {
    if (skip) return;
    let alive = true;
    const [ask, zone] = JSON.parse(key) as [ScheduleKind, string];
    const timer = setTimeout(() => {
      getBackend()
        .schedulePreview(ask, zone, 3)
        .then((slots) => {
          if (alive) setFound({ key, slots });
        })
        .catch(() => undefined);
    }, 150);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [key, skip]);
  if (skip) return null;
  // Only the answer for what the form shows.
  const slots = found?.key === key ? found.slots : null;
  return (
    <p className="field-hint next-starts" role="status">
      {slots === null
        ? 'Next starts: …'
        : slots.length === 0
          ? 'It would never start with this setting.'
          : `Next starts: ${slots.map(startTime).join(' · ')}${timezone === ownTimeZone() ? '' : ' (in your own time)'}`}
    </p>
  );
}

const startTime = (iso: string): string =>
  new Date(iso).toLocaleString(locale(), {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });

function KindEditor({
  kind,
  onChange,
}: {
  kind: ScheduleKind;
  onChange: (kind: ScheduleKind) => void;
}): React.JSX.Element {
  const simple = useSimple();
  // A cron that a person types can read as days of the week on the way.
  const [tab, setTab] = useState(
    weeklyTimes(kind) === undefined ? kind.kind : ('weekly' as const),
  );
  const weekly = tab === 'weekly' ? weeklyTimes(kind) : undefined;
  // The time goes along from one tab to another.
  const time = useRef({ hour: 8, minute: 0 });
  const at =
    kind.kind === 'daily' ? { hour: kind.hour, minute: kind.minute } : weeklyTimes(kind);
  const switchTab = (next: ScheduleKind['kind']): void => {
    if (at !== undefined) time.current = { hour: at.hour, minute: at.minute };
    setTab(next);
    switch (next) {
      case 'oneTime':
        onChange({ kind: 'oneTime', at: new Date(Date.now() + 3_600_000).toISOString() });
        break;
      case 'interval':
        onChange({ kind: 'interval', everySecs: 3600 });
        break;
      case 'daily':
        onChange({ kind: 'daily', ...time.current });
        break;
      case 'weekly':
        onChange(weeklyKind({ days: ['mon'], ...time.current }));
        break;
      case 'cron':
        onChange({
          kind: 'cron',
          expr: `${String(time.current.minute)} ${String(time.current.hour)} * * *`,
        });
        break;
    }
  };
  const changeWeekly = (patch: Partial<WeeklyTimes>): void => {
    if (weekly !== undefined) onChange(weeklyKind({ ...weekly, ...patch }));
  };
  return (
    <div className="field">
      <span className="field-label" id="schedule-cadence-label">
        When
      </span>
      <Segmented
        labelledBy="schedule-cadence-label"
        className="cadence-switch"
        value={tab}
        onChange={switchTab}
        options={[
          { value: 'daily', label: 'Every day' },
          { value: 'weekly', label: 'Some days' },
          { value: 'interval', label: 'Again and again' },
          { value: 'oneTime', label: 'Once' },
          // A line for experts. A schedule that has one keeps it in sight.
          ...(simple && tab !== 'cron'
            ? []
            : [{ value: 'cron' as const, label: 'Cron' }]),
        ]}
      />
      {kind.kind === 'oneTime' && (
        <input
          className="input"
          type="datetime-local"
          aria-label="Start once at"
          value={toLocalInputValue(kind.at)}
          onChange={(e) => {
            const moment = fromLocalInputValue(e.target.value);
            // Keep the last valid time while the field is being cleared.
            if (moment !== null) onChange({ kind: 'oneTime', at: moment });
          }}
        />
      )}
      {kind.kind === 'interval' && (
        <EveryFields
          everySecs={kind.everySecs}
          onChange={(everySecs) => onChange({ kind: 'interval', everySecs })}
        />
      )}
      {kind.kind === 'daily' && (
        <TimeFields
          hour={kind.hour}
          minute={kind.minute}
          onChange={(clock) => onChange({ kind: 'daily', ...clock })}
        />
      )}
      {weekly !== undefined && (
        <>
          <WeekdayPicker days={weekly.days} onChange={(days) => changeWeekly({ days })} />
          <TimeFields
            hour={weekly.hour}
            minute={weekly.minute}
            onChange={(clock) => changeWeekly(clock)}
          />
        </>
      )}
      {tab === 'cron' && kind.kind === 'cron' && (
        <label className="field-hint">
          For experts: minute, hour, day, month, weekday
          <input
            className="input"
            value={kind.expr}
            placeholder="0 8 * * *"
            onChange={(e) => onChange({ kind: 'cron', expr: e.target.value })}
          />
        </label>
      )}
    </div>
  );
}

const UNITS = [
  { seconds: 86_400, label: 'days' },
  { seconds: 3_600, label: 'hours' },
  { seconds: 60, label: 'minutes' },
  // Only for a schedule that has it already.
  { seconds: 1, label: 'seconds' },
] as const;

function EveryFields({
  everySecs,
  onChange,
}: {
  everySecs: number;
  onChange: (everySecs: number) => void;
}): React.JSX.Element {
  const [unit, setUnit] = useState<number>(
    () => UNITS.find(({ seconds }) => everySecs % seconds === 0)?.seconds ?? 1,
  );
  const [hadSeconds] = useState(unit === 1);
  const [text, setText] = useState(String(everySecs / unit));
  const change = (typed: string, seconds: number): void => {
    setText(typed);
    setUnit(seconds);
    onChange(Number(typed) * seconds);
  };
  return (
    <div className="time-fields">
      <span>Every</span>
      <input
        className="input"
        type="number"
        min={1}
        aria-label="How many"
        value={text}
        onChange={(e) => change(e.target.value, unit)}
      />
      <select
        className="input"
        aria-label="Minutes, hours or days"
        value={unit}
        onChange={(e) => change(text, Number(e.target.value))}
      >
        {UNITS.filter(({ seconds }) => seconds > 1 || hadSeconds).map(
          ({ seconds, label }) => (
            <option key={seconds} value={seconds}>
              {shown(label)}
            </option>
          ),
        )}
      </select>
    </div>
  );
}

/** Any set of weekdays, one at least: the last chosen day stays on. */
function WeekdayPicker({
  days,
  onChange,
}: {
  days: WeekdayDto[];
  onChange: (days: WeekdayDto[]) => void;
}): React.JSX.Element {
  return (
    <div className="chip-toggles weekday-picker" role="group" aria-label="Days">
      {WEEKDAYS.map((day) => {
        const chosen = days.includes(day);
        const last = chosen && days.length === 1;
        return (
          <button
            key={day}
            type="button"
            className="chip-toggle"
            aria-label={DAY_NAMES[day]}
            aria-pressed={chosen}
            aria-disabled={last}
            title={last ? 'Pick another day first. One day is needed.' : DAY_NAMES[day]}
            onClick={() => {
              if (last) return;
              onChange(chosen ? days.filter((d) => d !== day) : [...days, day]);
            }}
          >
            {DAY_NAMES[day].slice(0, 3)}
          </button>
        );
      })}
    </div>
  );
}

const HOURS = Array.from({ length: 24 }, (_, hour) => hour);
const MINUTES = Array.from({ length: 60 }, (_, minute) => minute);
/** "8 AM" or "08", as this computer writes hours. */
const hourText = (hour: number): string =>
  /[ap]\.?\s?m/i.test(clockText({ hour, minute: 0 }))
    ? new Date(2026, 0, 1, hour).toLocaleTimeString(locale(), { hour: 'numeric' })
    : String(hour).padStart(2, '0');

function TimeFields({
  hour,
  minute,
  onChange,
}: {
  hour: number;
  minute: number;
  onChange: (clock: { hour: number; minute: number }) => void;
}): React.JSX.Element {
  return (
    <div className="time-fields">
      <span>At</span>
      <select
        className="input"
        aria-label="Hour"
        value={hour}
        onChange={(e) => onChange({ hour: Number(e.target.value), minute })}
      >
        {HOURS.map((one) => (
          <option key={one} value={one}>
            {hourText(one)}
          </option>
        ))}
      </select>
      <span aria-hidden="true">:</span>
      <select
        className="input"
        aria-label="Minute"
        value={minute}
        onChange={(e) => onChange({ hour, minute: Number(e.target.value) })}
      >
        {MINUTES.map((one) => (
          <option key={one} value={one}>
            {String(one).padStart(2, '0')}
          </option>
        ))}
      </select>
    </div>
  );
}
