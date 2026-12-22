import { useCallback, useEffect, useRef, useState } from 'react';
import { getBackend } from '../lib/backend';
import { BUDGET_SETTING, monthName, type Budget, type BudgetStatus } from '../lib/budget';
import { errorMessage } from '../lib/errors';
import { formatUsd, type ProviderPlans, type UsageSummary } from '../lib/usage';
import { Notice, useNoticeMessage } from './Notice';

/**
 * The monthly budget for AI steps. A new summary or other plans may change
 * what this month has cost, so both read it again.
 */
export function BudgetSection({
  summary,
  plans,
}: {
  summary: UsageSummary;
  plans: ProviderPlans;
}): React.JSX.Element | null {
  const [status, setStatus] = useState<BudgetStatus | null>(null);
  const [amount, setAmount] = useState('');
  const [hold, setHold] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage, messageVariant, messageEvent] = useNoticeMessage();

  const load = useCallback(
    (reset: boolean): Promise<void> =>
      getBackend()
        .budgetStatus()
        .then((next) => {
          setStatus(next);
          if (!reset) return;
          setAmount(next.budget === undefined ? '' : String(next.budget.monthlyUsd));
          setHold(next.budget?.holdAutomations ?? true);
        }),
    [],
  );
  const filled = useRef(false);
  useEffect(() => {
    load(!filled.current).then(
      () => {
        // From here on the form may hold an amount that is not saved.
        filled.current = true;
      },
      // A desktop before 1.1 has no budget: the section stays away.
      () => {},
    );
  }, [load, summary, plans]);

  const save = async (budget: Budget | null): Promise<void> => {
    setSaving(true);
    try {
      await getBackend().setSetting(
        BUDGET_SETTING,
        budget === null ? '' : JSON.stringify(budget),
      );
      await load(true);
      setMessage(budget === null ? 'Removed the monthly budget.' : 'Saved the budget.');
    } catch (err) {
      setMessage(errorMessage(err), 'error');
    } finally {
      setSaving(false);
    }
  };

  if (status === null) return null;
  const { budget } = status;
  const percent =
    budget === undefined
      ? 0
      : Math.min(100, Math.round((status.spentUsd / budget.monthlyUsd) * 100));
  const level = percent >= 100 ? ' is-over' : percent >= 80 ? ' is-near' : '';
  return (
    <section
      id="usage-budget"
      className="usage-budget"
      aria-labelledby="usage-budget-title"
      tabIndex={-1}
    >
      <h2 id="usage-budget-title">Monthly budget</h2>
      <p className="field-hint section-hint">
        Counts the cost that your CLIs report. Tools with a monthly fee or free use in
        Your plans do not count. Orchevia tells you at 80 and 100 percent.
      </p>
      <p>
        <strong>{formatUsd(status.spentUsd)}</strong>
        {budget === undefined ? '' : ` of ${formatUsd(budget.monthlyUsd)}`} in{' '}
        {monthName(status.month)}
      </p>
      {budget !== undefined && (
        <div
          className={`budget-bar${level}`}
          role="meter"
          aria-label="Budget used this month"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent}
        >
          <span style={{ width: `${String(percent)}%` }} />
        </div>
      )}
      {status.unknownAttempts > 0 && (
        <p className="field-hint">
          {status.unknownAttempts === 1
            ? '1 AI step reported no cost, so the real amount may be higher.'
            : `${String(status.unknownAttempts)} AI steps reported no cost, so the real amount may be higher.`}
        </p>
      )}
      <form
        className="budget-form"
        onSubmit={(event) => {
          event.preventDefault();
          void save({ monthlyUsd: Number(amount), holdAutomations: hold });
        }}
      >
        <div className="field">
          <label className="field-label" htmlFor="budget-amount">
            Budget per month (USD)
          </label>
          <input
            id="budget-amount"
            className="input"
            type="number"
            inputMode="decimal"
            min="0.01"
            max="100000"
            step="0.01"
            required
            value={amount}
            onChange={(event) => {
              setAmount(event.target.value);
            }}
          />
        </div>
        <label className="budget-hold">
          <input
            type="checkbox"
            checked={hold}
            onChange={(event) => {
              setHold(event.target.checked);
            }}
          />
          Hold schedules and watchers with AI steps when it is used up
        </label>
        <div className="settings-row">
          <button type="submit" className="btn" disabled={saving}>
            {saving ? 'Saving…' : 'Save budget'}
          </button>
          {budget !== undefined && (
            <button
              type="button"
              className="btn btn-ghost"
              disabled={saving}
              onClick={() => {
                void save(null);
              }}
            >
              Remove budget
            </button>
          )}
        </div>
      </form>
      {message !== null && (
        <Notice
          variant={messageVariant}
          eventId={messageEvent}
          onDismiss={() => {
            setMessage(null);
          }}
        >
          {message}
        </Notice>
      )}
    </section>
  );
}
