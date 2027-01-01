import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import api, { describeError } from '../api';
import { formatDay, formatMoney } from '../format';
import { useWorkspace } from '../workspace';
import { ErrorNote, Field } from './Form';

const linkButton = 'font-body text-[12px] font-semibold hover:underline disabled:opacity-50';
const monthYear = (day) => formatDay(day, { month: 'short', year: 'numeric' });
const months = (n) => {
  const years = Math.floor(n / 12);
  const rest = n % 12;
  const part = (count, unit) => (count ? `${count} ${unit}${count === 1 ? '' : 's'}` : '');
  return [part(years, 'year'), part(rest, 'month')].filter(Boolean).join(' ') || 'Paid off';
};

function TermsForm({ debt, onDone }) {
  const { terms } = debt;
  const [withSchedule, setWithSchedule] = useState(terms ? terms.originalAmount !== null : debt.type === 'loan');
  const [form, setForm] = useState({
    annualRate: terms?.annualRate ?? '',
    minimumPayment: terms?.minimumPayment ?? '',
    originalAmount: terms?.originalAmount ?? '',
    termMonths: terms?.termMonths ?? '',
    firstPaymentDate: terms?.firstPaymentDate ?? '',
  });
  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value }));
  const save = useMutation({
    mutationFn: async () =>
      api.put(`/api/debts/${debt.id}`, {
        annualRate: Number(form.annualRate),
        ...(form.minimumPayment !== '' ? { minimumPayment: Number(form.minimumPayment) } : {}),
        ...(withSchedule
          ? {
              originalAmount: Number(form.originalAmount),
              termMonths: Number(form.termMonths),
              firstPaymentDate: form.firstPaymentDate,
            }
          : {}),
      }),
    onSuccess: onDone,
  });
  const number = (key, props) => (
    <input type="number" value={form[key]} onChange={set(key)} className="mc-input w-full" {...props} />
  );
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
      className="mt-4 border-t border-line pt-4"
    >
      <ErrorNote>{save.error && describeError(save.error, 'Check the rate and the payment.')}</ErrorNote>
      <div className="grid grid-cols-1 items-end gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <Field label="Interest Rate (% a Year)">{number('annualRate', { required: true, min: 0, max: 100, step: '0.001' })}</Field>
        <Field label={withSchedule ? 'Monthly Payment (Optional)' : 'Minimum Payment'}>
          {number('minimumPayment', { required: !withSchedule, min: 0.01, step: '0.01', placeholder: withSchedule ? 'Worked out for you' : '' })}
        </Field>
        {withSchedule && (
          <>
            <Field label="Amount Borrowed">{number('originalAmount', { required: true, min: 0.01, step: '0.01' })}</Field>
            <Field label="Number of Months">{number('termMonths', { required: true, min: 1, max: 600, step: 1 })}</Field>
            <Field label="First Payment">
              <input required type="date" value={form.firstPaymentDate} onChange={set('firstPaymentDate')} className="mc-input w-full" />
            </Field>
          </>
        )}
      </div>
      <label className="mt-4 flex items-center gap-2 font-body text-[12.5px] text-charcoal">
        <input type="checkbox" checked={withSchedule} onChange={(e) => setWithSchedule(e.target.checked)} />
        This is a loan with a fixed number of payments
      </label>
      <div className="mt-4 flex items-center gap-4">
        <button type="submit" disabled={save.isPending} className="mc-btn-primary">
          {save.isPending ? 'Saving…' : 'Save Terms'}
        </button>
        <button type="button" onClick={onDone} className={`${linkButton} text-charcoal-soft`}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function Schedule({ debtId, extra }) {
  const [showAll, setShowAll] = useState(false);
  const { data, error } = useQuery({
    queryKey: ['debts', debtId, 'schedule', extra],
    queryFn: async () => (await api.get(`/api/debts/${debtId}/schedule`, { params: { extra } })).data,
    placeholderData: keepPreviousData,
  });
  if (!data) {
    return <p className="mt-4 font-body text-[13px] text-charcoal-soft">{error ? describeError(error, "Couldn't load it.") : 'Loading…'}</p>;
  }
  const { schedule, remaining, withExtra, saved } = data;
  const rows = schedule ? (showAll ? schedule.rows : schedule.rows.slice(0, 12)) : [];
  return (
    <div className="mt-4 border-t border-line pt-4 font-body text-[13px] text-charcoal">
      {remaining ? (
        <p>
          From today's balance: {months(remaining.months)} left, {formatMoney(remaining.totalInterest)} more in interest
          {remaining.payoffDate && `, done ${monthYear(remaining.payoffDate)}`}.
        </p>
      ) : (
        <p className="text-negative">This payment does not cover the interest, so the balance never goes down.</p>
      )}
      {extra > 0 && withExtra && (
        <p className="mt-1 text-green">
          Paying {formatMoney(extra)} more a month: {months(withExtra.months)}
          {saved && `, saving ${formatMoney(saved.interest)} in interest`}.
        </p>
      )}
      {schedule && (
        <>
          <p className="mb-3 mt-4 text-charcoal-soft">
            Original schedule: {formatMoney(schedule.totalInterest)} interest in all, ending {monthYear(schedule.payoffDate)}. It puts the
            balance at {formatMoney(schedule.scheduledBalance)} now.
          </p>
          <div className="max-h-[420px] overflow-auto">
            <table className="mc-table mc-table-compact" style={{ minWidth: '560px' }}>
              <thead>
                <tr>
                  <th>#</th>
                  <th>Date</th>
                  <th className="text-right">Payment</th>
                  <th className="text-right">Interest</th>
                  <th className="text-right">Principal</th>
                  <th className="text-right">Balance</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.number} className="mc-tnum text-[12.5px]">
                    <td>{r.number}</td>
                    <td>{formatDay(r.date)}</td>
                    <td className="text-right">{formatMoney(r.payment)}</td>
                    <td className="text-right">{formatMoney(r.interest)}</td>
                    <td className="text-right">{formatMoney(r.principal)}</td>
                    <td className="text-right">{formatMoney(r.balance)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {schedule.rows.length > 12 && (
            <button onClick={() => setShowAll((s) => !s)} className={`${linkButton} mt-3 text-charcoal`}>
              {showAll ? 'Show the first 12' : `Show all ${schedule.rows.length} payments`}
            </button>
          )}
        </>
      )}
    </div>
  );
}

function DebtCard({ debt, extra, canEdit, refresh }) {
  const [mode, setMode] = useState(null); // 'terms' | 'schedule'
  const forget = useMutation({ mutationFn: async () => api.delete(`/api/debts/${debt.id}`), onSettled: refresh });
  const { terms } = debt;
  return (
    <div className="mc-card mb-3 p-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="font-display text-[15px] font-bold text-charcoal">{debt.name}</div>
          <div className="mc-tnum font-body text-[12.5px] text-charcoal-soft">
            {terms ? `${terms.annualRate}% a year, ${formatMoney(terms.minimumPayment)} a month` : 'Add its rate and payment to include it in your plan.'}
          </div>
        </div>
        <span className="mc-tnum font-body text-[15px] font-semibold text-charcoal">{formatMoney(debt.balance)}</span>
      </div>
      <div className="mt-3 flex flex-wrap gap-4">
        {terms && (
          <button onClick={() => setMode(mode === 'schedule' ? null : 'schedule')} className={`${linkButton} text-charcoal`}>
            {mode === 'schedule' ? 'Hide Schedule' : 'Schedule'}
          </button>
        )}
        {canEdit && (
          <button onClick={() => setMode(mode === 'terms' ? null : 'terms')} className={`${linkButton} ${terms ? 'text-charcoal' : 'text-green'}`}>
            {terms ? 'Edit Terms' : 'Add Terms'}
          </button>
        )}
        {canEdit && terms && (
          <button onClick={() => forget.mutate()} disabled={forget.isPending} className={`${linkButton} text-negative`}>
            Remove Terms
          </button>
        )}
      </div>
      {mode === 'terms' && (
        <TermsForm
          debt={debt}
          onDone={() => {
            setMode(null);
            refresh();
          }}
        />
      )}
      {mode === 'schedule' && terms && <Schedule debtId={debt.id} extra={extra} />}
    </div>
  );
}

function PlanCard({ title, help, plan, baseline }) {
  return (
    <div className="mc-card p-5">
      <h3 className="font-display text-[15px] font-bold text-charcoal">{title}</h3>
      <p className="mb-4 font-body text-[12px] text-charcoal-soft">{help}</p>
      {plan ? (
        <>
          <div className="font-display text-[20px] font-bold text-charcoal">{months(plan.months)}</div>
          <div className="mc-tnum font-body text-[12.5px] text-charcoal-soft">
            {formatMoney(plan.totalInterest)} in interest, done {monthYear(plan.payoffDate)}
          </div>
          {baseline && baseline.totalInterest > plan.totalInterest && (
            <div className="mc-tnum mt-1 font-body text-[12.5px] font-semibold text-green">
              Saves {formatMoney((Math.round(baseline.totalInterest * 100) - Math.round(plan.totalInterest * 100)) / 100)}
            </div>
          )}
          <ol className="mt-4 space-y-1.5 border-t border-line pt-3 font-body text-[12.5px] text-charcoal">
            {plan.order.map((d, i) => (
              <li key={d.id} className="flex justify-between gap-4">
                <span>
                  {i + 1}. {d.name}
                </span>
                <span className="text-charcoal-soft">{monthYear(d.payoffDate)}</span>
              </li>
            ))}
          </ol>
        </>
      ) : (
        <p className="font-body text-[12.5px] text-negative">These payments do not cover the interest. Add more each month.</p>
      )}
    </div>
  );
}

export default function Debts() {
  const { canEdit } = useWorkspace();
  const queryClient = useQueryClient();
  const [input, setInput] = useState('');
  const [extra, setExtra] = useState(0);
  useEffect(() => {
    const timer = setTimeout(() => setExtra(Math.max(0, Math.round(Number(input) * 100) / 100 || 0)), 400);
    return () => clearTimeout(timer);
  }, [input]);

  const { data, error } = useQuery({
    queryKey: ['debts', extra],
    queryFn: async () => (await api.get('/api/debts', { params: { extra } })).data,
    placeholderData: keepPreviousData,
  });
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['debts'] });

  return (
    <div className="p-10">
      <h1 className="mb-1 font-display text-2xl font-bold text-charcoal">Loans &amp; Debt</h1>
      <p className="mb-6 max-w-lg font-body text-[13.5px] text-charcoal-soft">
        What you owe, when it ends, and how to get there sooner. These are estimates: your lender's own figures decide.
      </p>
      <ErrorNote>{error && describeError(error, "Couldn't load your debts.")}</ErrorNote>

      {!data ? (
        !error && <p className="font-body text-[13px] text-charcoal-soft">Loading…</p>
      ) : data.debts.length === 0 ? (
        <p className="font-body text-[13px] text-charcoal-soft">
          No cards or loans yet. Link one, or add one by hand, on the Connect Bank page.
        </p>
      ) : (
        <>
          {data.plans && (
            <section className="mb-8">
              <div className="mb-4 flex flex-wrap items-end justify-between gap-4">
                <div>
                  <h2 className="font-display text-xl font-bold text-charcoal">Payoff Plan</h2>
                  <p className="font-body text-[12.5px] text-charcoal-soft">
                    Covers {data.included.length} of {data.debts.length} debts. A paid-off debt's payment moves on to the next.
                  </p>
                </div>
                <Field label="Extra Each Month">
                  <input type="number" min="0" step="0.01" value={input} onChange={(e) => setInput(e.target.value)} placeholder="0.00" className="mc-input w-36" />
                </Field>
              </div>
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
                <PlanCard title="Avalanche" help="Highest rate first. Costs the least interest." plan={data.plans.avalanche} baseline={data.plans.minimumsOnly} />
                <PlanCard title="Snowball" help="Smallest balance first. Clears a debt soonest." plan={data.plans.snowball} baseline={data.plans.minimumsOnly} />
                <PlanCard title="No Extra" help="The same monthly total as today." plan={data.plans.minimumsOnly} />
              </div>
            </section>
          )}
          <div className="mb-3 flex items-baseline justify-between">
            <h2 className="font-display text-xl font-bold text-charcoal">What You Owe</h2>
            <span className="mc-tnum font-body text-[14px] font-semibold text-charcoal">{formatMoney(data.total)}</span>
          </div>
          {data.debts.map((debt) => (
            <DebtCard key={debt.id} debt={debt} extra={extra} canEdit={canEdit} refresh={refresh} />
          ))}
        </>
      )}
    </div>
  );
}
