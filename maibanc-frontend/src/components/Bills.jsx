import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import api, { describeError } from '../api';
import { formatDay, formatMoney, localToday } from '../format';
import { useWorkspace } from '../workspace';
import { ErrorNote, Field } from './Form';
import MatchPicker from './MatchPicker';

const FREQUENCIES = {
  monthly: 'Monthly',
  once: 'One time',
  weekly: 'Weekly',
  biweekly: 'Every 2 weeks',
  quarterly: 'Every 3 months',
  yearly: 'Yearly',
};
const STATUS = {
  overdue: ['Overdue', 'bg-coral-soft text-negative'],
  due: ['Due soon', 'bg-gold-soft text-charcoal'],
  upcoming: ['Upcoming', 'bg-blue-soft text-blue'],
  settled: ['Done', 'bg-green-soft text-green'],
};
const EMPTY = { name: '', amount: '', frequency: 'monthly', nextDue: '', remindDays: '3', accountId: '', category: '', contactId: '', reference: '', billedOn: '' };
const linkButton = 'font-body text-[12px] font-semibold hover:underline disabled:opacity-50';

function BillForm({ initial, billId, accounts, onDone }) {
  const { current } = useWorkspace();
  const [form, setForm] = useState(initial);
  const { data: contacts } = useQuery({
    queryKey: ['contacts'],
    queryFn: async () => (await api.get('/api/contacts')).data.contacts,
    enabled: current.businessTools,
  });
  const vendors = (contacts ?? []).filter((c) => (c.isVendor && !c.archived) || c.id === form.contactId);
  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value }));
  const save = useMutation({
    mutationFn: async () => {
      const body = {
        name: form.name,
        amount: parseFloat(form.amount),
        frequency: form.frequency,
        remindDays: parseInt(form.remindDays, 10) || 0,
        accountId: form.accountId || null,
        ...(form.category ? { category: form.category } : {}),
        ...(current.businessTools ? { contactId: form.contactId || null, reference: form.reference, billedOn: form.billedOn || null } : {}),
        // Sending an unchanged due date would restart the schedule from it.
        ...(billId && form.nextDue === initial.nextDue ? {} : { nextDue: form.nextDue }),
      };
      return billId ? api.patch(`/api/bills/${billId}`, body) : api.post('/api/bills', body);
    },
    onSuccess: onDone,
  });
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
      className="mc-card mb-6 p-5"
    >
      <ErrorNote>{save.error && describeError(save.error, 'Check the amount and the due date.')}</ErrorNote>
      <div className="grid grid-cols-1 items-end gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <Field label="Bill">
          <input required maxLength={80} value={form.name} onChange={set('name')} placeholder="Electricity" className="mc-input w-full" />
        </Field>
        <Field label="Amount">
          <input required type="number" min="0.01" step="0.01" value={form.amount} onChange={set('amount')} placeholder="0.00" className="mc-input w-full" />
        </Field>
        <Field label="Next Due">
          <input required={!billId} type="date" value={form.nextDue} onChange={set('nextDue')} className="mc-input w-full" />
        </Field>
        <Field label="Repeats">
          <select value={form.frequency} onChange={set('frequency')} className="mc-select w-full">
            {Object.entries(FREQUENCIES).map(([id, label]) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Remind Me (Days Before)">
          <input type="number" min="0" max="60" value={form.remindDays} onChange={set('remindDays')} className="mc-input w-full" />
        </Field>
        <Field label="Paid From">
          <select value={form.accountId} onChange={set('accountId')} className="mc-select w-full">
            <option value="">Not set</option>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.nickname ?? a.name}
              </option>
            ))}
          </select>
        </Field>
        {current.businessTools && (
          <>
            <Field label="Vendor">
              <select value={form.contactId} onChange={set('contactId')} className="mc-select w-full">
                <option value="">Not set</option>
                {vendors.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Their Bill Number">
              <input maxLength={60} value={form.reference} onChange={set('reference')} className="mc-input w-full" />
            </Field>
            <Field label="Expense Category">
              <input maxLength={60} value={form.category} onChange={set('category')} className="mc-input w-full" />
            </Field>
            <Field label="Bill Date">
              <input type="date" max={form.nextDue || undefined} value={form.billedOn} onChange={set('billedOn')} className="mc-input w-full" />
            </Field>
            <p className="self-center font-body text-[12px] text-charcoal-soft lg:col-span-2">
              With a bill date, this counts as money you owe from that day, in Money Owed and your statements. Without one, it is only a reminder.
            </p>
          </>
        )}
      </div>
      <div className="mt-4 flex items-center gap-4">
        <button type="submit" disabled={save.isPending} className="mc-btn-primary">
          {save.isPending ? 'Saving…' : billId ? 'Save Changes' : 'Add Bill'}
        </button>
        <button type="button" onClick={onDone} className={`${linkButton} text-charcoal-soft`}>
          Cancel
        </button>
      </div>
    </form>
  );
}

/** Asks what was paid, because many bills differ from month to month. */
function MarkPaid({ bill, onPay, onCancel, pending }) {
  const [amount, setAmount] = useState(String(bill.left));
  const [paidOn, setPaidOn] = useState(localToday);
  const [matching, setMatching] = useState(Boolean(bill.billedOn));
  const [part, setPart] = useState(true);
  const isLess = Boolean(bill.billedOn) && parseFloat(amount) < bill.left;
  return (
    <div className="border-t border-line pt-4">
      {bill.billedOn && (
        <div className="mb-4 flex flex-wrap gap-4 font-body text-[13px] text-charcoal">
          <label className="flex items-center gap-2">
            <input type="radio" checked={matching} onChange={() => setMatching(true)} /> It is in my bank transactions
          </label>
          <label className="flex items-center gap-2">
            <input type="radio" checked={!matching} onChange={() => setMatching(false)} /> It isn't there, or not yet
          </label>
        </div>
      )}
      {matching ? (
        <>
          <MatchPicker
            url={`/api/bills/${bill.id}/matches`}
            pending={pending}
            onPick={(t) => onPay({ dueDate: bill.nextDue, transactionId: t.id, part: true })}
          />
          <button type="button" onClick={onCancel} className={`${linkButton} mt-3 text-charcoal-soft`}>
            Cancel
          </button>
        </>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            onPay({ dueDate: bill.nextDue, paidOn, amount: parseFloat(amount), ...(isLess && part ? { part: true } : {}) });
          }}
          className="flex flex-wrap items-end gap-4"
        >
          <Field label="Amount Paid">
            <input autoFocus required type="number" min="0.01" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} className="mc-input w-32" />
          </Field>
          <Field label="Paid On">
            <input required type="date" value={paidOn} onChange={(e) => setPaidOn(e.target.value)} className="mc-input" />
          </Field>
          {isLess && (
            <label className="flex items-center gap-2 pb-2.5 font-body text-[12.5px] text-charcoal">
              <input type="checkbox" checked={part} onChange={(e) => setPart(e.target.checked)} /> The rest is still owed
            </label>
          )}
          <button type="submit" disabled={pending} className="mc-btn-primary">
            {isLess && part ? 'Record Part Payment' : 'Mark Paid'}
          </button>
          <button type="button" onClick={onCancel} className={`${linkButton} pb-2.5 text-charcoal-soft`}>
            Cancel
          </button>
        </form>
      )}
    </div>
  );
}

/** What was paid and when. On a bill that counts as owed, each payment can be matched to its bank transaction. */
function History({ bill, canEdit, act }) {
  const [matching, setMatching] = useState(null);
  const row = (p, text) => (
    <li key={p.id} className="mc-tnum">
      <span className="flex flex-wrap items-center gap-x-4">
        <span>
          Due {formatDay(p.dueDate)}: {text}
          {p.transaction && `, ${p.transaction.name}`}
        </span>
        {canEdit && p.paidOn && p.transaction && (
          <button
            onClick={() => act.mutate({ action: 'match', paymentId: p.id, body: { transactionId: null } })}
            disabled={act.isPending}
            className={`${linkButton} text-charcoal`}
          >
            Unmatch
          </button>
        )}
        {canEdit && p.paidOn && !p.transaction && bill.billedOn && (
          <button onClick={() => setMatching(matching === p.id ? null : p.id)} className={`${linkButton} text-green`}>
            Match
          </button>
        )}
      </span>
      {matching === p.id && (
        <div className="my-2">
          <MatchPicker
            url={`/api/bills/${bill.id}/matches?payment=${p.id}`}
            pending={act.isPending}
            onPick={(t) => act.mutate({ action: 'match', paymentId: p.id, body: { transactionId: t.id } })}
          />
        </div>
      )}
    </li>
  );
  return (
    <ul className="space-y-1 font-body text-[12.5px] text-charcoal-soft">
      {bill.parts.map((p) => row(p, `${formatMoney(p.amount)} part payment on ${formatDay(p.paidOn)}`))}
      {bill.payments.map((p) => row(p, p.paidOn ? `${formatMoney(p.amount)} paid ${formatDay(p.paidOn)}` : 'skipped'))}
    </ul>
  );
}

function BillCard({ bill, accounts, canEdit, refresh }) {
  const [mode, setMode] = useState(null); // 'pay' | 'edit' | 'delete' | 'history'
  const act = useMutation({
    mutationFn: async ({ action, body, paymentId }) => {
      if (action === 'delete') return api.delete(`/api/bills/${bill.id}`);
      if (action === 'match') return api.patch(`/api/bills/${bill.id}/payments/${paymentId}`, body);
      return api.post(`/api/bills/${bill.id}/${action}`, body);
    },
    onSuccess: () => setMode(null),
    onSettled: refresh,
  });
  const toggle = (next) => setMode(mode === next ? null : next);
  const [label, tone] = STATUS[bill.status];
  const recorded = bill.payments.length + bill.parts.length;

  if (mode === 'edit') {
    return (
      <BillForm
        billId={bill.id}
        accounts={accounts}
        initial={{
          name: bill.name,
          amount: String(bill.amount),
          frequency: bill.frequency,
          nextDue: bill.nextDue ?? '',
          remindDays: String(bill.remindDays),
          accountId: bill.account?.id ?? '',
          category: bill.category ?? '',
          contactId: bill.vendor?.id ?? '',
          reference: bill.reference ?? '',
          billedOn: bill.billedOn ?? '',
        }}
        onDone={() => {
          setMode(null);
          refresh();
        }}
      />
    );
  }
  return (
    <div className="mc-card mb-3 space-y-4 p-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 font-display text-[15px] font-bold text-charcoal">
            {bill.name}
            <span className={`mc-chip font-body ${tone}`}>{label}</span>
          </div>
          <div className="mt-1 font-body text-[12.5px] text-charcoal-soft">
            {bill.nextDue ? `Due ${formatDay(bill.nextDue)}, ` : ''}
            {FREQUENCIES[bill.frequency].toLowerCase()}
            {bill.account && `, from ${bill.account.name}`}
            {(bill.vendor || bill.reference) && (
              <span className="block">{[bill.vendor?.name, bill.reference].filter(Boolean).join(', ')}</span>
            )}
          </div>
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-4">
          <span className="mc-tnum font-body text-[15px] font-semibold text-charcoal">
            {formatMoney(bill.amount)}
            {bill.nextDue && bill.left < bill.amount && (
              <span className="block text-[12px] font-normal text-charcoal-soft">{formatMoney(bill.left)} left</span>
            )}
          </span>
          {canEdit && bill.nextDue && (
            <button onClick={() => toggle('pay')} className="mc-btn-secondary text-[12px]">
              Mark Paid
            </button>
          )}
        </div>
      </div>

      {mode === 'pay' && (
        <MarkPaid bill={bill} pending={act.isPending} onCancel={() => setMode(null)} onPay={(body) => act.mutate({ action: 'pay', body })} />
      )}
      {act.error && <ErrorNote>{describeError(act.error, 'That did not work.')}</ErrorNote>}

      <div className="flex flex-wrap gap-4">
        {recorded > 0 && (
          <button onClick={() => toggle('history')} className={`${linkButton} text-charcoal`}>
            History ({recorded})
          </button>
        )}
        {canEdit && (
          <>
            {recorded > 0 && (
              <button onClick={() => act.mutate({ action: 'undo' })} disabled={act.isPending} className={`${linkButton} text-charcoal`}>
                Undo Last
              </button>
            )}
            {bill.nextDue && (
              <button
                onClick={() => act.mutate({ action: 'skip', body: { dueDate: bill.nextDue } })}
                disabled={act.isPending}
                className={`${linkButton} text-charcoal`}
              >
                Skip This One
              </button>
            )}
            <button onClick={() => setMode('edit')} className={`${linkButton} text-charcoal`}>
              Edit
            </button>
            {mode === 'delete' ? (
              <button onClick={() => act.mutate({ action: 'delete' })} disabled={act.isPending} className={`${linkButton} text-negative`}>
                Delete with its history?
              </button>
            ) : (
              <button onClick={() => setMode('delete')} className={`${linkButton} text-negative`}>
                Delete
              </button>
            )}
          </>
        )}
      </div>
      {mode === 'history' && <History bill={bill} canEdit={canEdit} act={act} />}
    </div>
  );
}

export default function Bills() {
  const { canEdit } = useWorkspace();
  const queryClient = useQueryClient();
  const [adding, setAdding] = useState(null); // the form's starting values
  const { data, isLoading, error } = useQuery({
    queryKey: ['bills'],
    queryFn: async () => (await api.get('/api/bills')).data,
  });
  const { data: accountsData } = useQuery({
    queryKey: ['accounts'],
    queryFn: async () => (await api.get('/api/accounts')).data,
  });
  const accounts = (accountsData?.accounts ?? []).filter((a) => a.type !== 'asset');
  // A payment can change what a transaction counts as, and so every report.
  const refresh = () => queryClient.invalidateQueries();

  return (
    <div className="p-8">
      <div className="mb-6 flex items-start justify-between gap-4">
        <div>
          <h1 className="mb-1 font-display text-2xl font-bold text-charcoal">Bills</h1>
          <p className="max-w-lg font-body text-[13.5px] text-charcoal-soft">
            Reminders show on the dashboard. Marking a bill paid keeps a record; it does not send money.
          </p>
        </div>
        {canEdit && !adding && (
          <button onClick={() => setAdding(EMPTY)} className="mc-btn-primary shrink-0">
            Add Bill
          </button>
        )}
      </div>

      {adding && (
        <BillForm
          key={adding.name}
          initial={adding}
          accounts={accounts}
          onDone={() => {
            setAdding(null);
            refresh();
          }}
        />
      )}

      {isLoading ? (
        <p className="font-body text-[13px] text-charcoal-soft">Loading…</p>
      ) : error ? (
        <ErrorNote>{describeError(error, "Couldn't load your bills.")}</ErrorNote>
      ) : data.bills.length > 0 ? (
        data.bills.map((bill) => <BillCard key={bill.id} bill={bill} accounts={accounts} canEdit={canEdit} refresh={refresh} />)
      ) : (
        <p className="font-body text-[13px] text-charcoal-soft">No bills yet.</p>
      )}

      {canEdit && data?.suggestions.length > 0 && (
        <div className="mc-card mt-8 p-6">
          <h2 className="mb-1 font-display text-[15px] font-bold text-charcoal">Seen in Your Transactions</h2>
          <p className="mb-4 font-body text-[12.5px] text-charcoal-soft">Charges that repeat. Add the ones you want reminders for.</p>
          {data.suggestions.map((s) => (
            <div key={s.name} className="flex items-center justify-between gap-4 border-b border-line py-2.5 font-body text-[13px] last:border-0">
              <span className="text-charcoal">{s.name}</span>
              <span className="flex items-center gap-4">
                <span className="mc-tnum text-charcoal-soft">about {formatMoney(s.amount)}</span>
                <button
                  onClick={() => {
                    setAdding({ ...EMPTY, name: s.name, amount: s.amount.toFixed(2), nextDue: s.nextDue, category: s.category });
                    window.scrollTo({ top: 0 });
                  }}
                  className={`${linkButton} text-green`}
                >
                  Add
                </button>
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
