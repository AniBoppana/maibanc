import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import api, { describeError } from '../api';
import { formatDay, formatMoney } from '../format';
import { useWorkspace } from '../workspace';
import { ErrorNote, Field } from './Form';

const linkButton = 'font-body text-[12px] font-semibold hover:underline disabled:opacity-50';
const cents = (n) => Math.round(n * 100);

function StartForm({ accounts, statements, onStarted }) {
  const [accountId, setAccountId] = useState('');
  const [statementDate, setStatementDate] = useState('');
  const [opening, setOpening] = useState('');
  const [closing, setClosing] = useState('');
  const last = statements.find((s) => s.accountId === accountId); // latest first
  const owes = ['credit', 'loan'].includes(accounts.find((a) => a.id === accountId)?.type);

  const start = useMutation({
    mutationFn: async () =>
      (
        await api.post('/api/reconciliations', {
          accountId,
          statementDate,
          closingBalance: parseFloat(closing),
          ...(last ? {} : { openingBalance: parseFloat(opening) }),
        })
      ).data.reconciliation,
    onSuccess: (r) => onStarted(r.id),
  });
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        start.mutate();
      }}
      className="mc-card mb-6 p-5"
    >
      <ErrorNote>{start.error && describeError(start.error, "Check the statement's date and balances.")}</ErrorNote>
      <div className="flex flex-wrap items-end gap-4">
        <Field label="Account">
          <select required value={accountId} onChange={(e) => setAccountId(e.target.value)} className="mc-select w-56">
            <option value="">Choose an account</option>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.nickname ?? a.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Statement Date">
          <input required type="date" value={statementDate} onChange={(e) => setStatementDate(e.target.value)} className="mc-input" />
        </Field>
        <Field label="Opening Balance">
          <input
            required
            type="number"
            step="0.01"
            value={last ? last.closingBalance.toFixed(2) : opening}
            disabled={Boolean(last)}
            onChange={(e) => setOpening(e.target.value)}
            placeholder="0.00"
            className="mc-input w-36 disabled:opacity-60"
          />
        </Field>
        <Field label="Closing Balance">
          <input required type="number" step="0.01" value={closing} onChange={(e) => setClosing(e.target.value)} placeholder="0.00" className="mc-input w-36" />
        </Field>
        <button type="submit" disabled={start.isPending} className="mc-btn-primary">
          {start.isPending ? 'Starting…' : 'Start'}
        </button>
      </div>
      <p className="mt-3 font-body text-[12px] text-charcoal-soft">
        {last && 'The opening balance is where the last statement ended. '}
        {owes ? 'Enter what you owe as a positive number.' : 'Copy the balances as your statement shows them.'}
      </p>
    </form>
  );
}

function Statement({ id, onClose }) {
  const { canEdit } = useWorkspace();
  const queryClient = useQueryClient();
  const [changed, setChanged] = useState(null); // the ticks, once they differ from what was loaded
  const key = ['reconciliation', id];
  const { data, error } = useQuery({
    queryKey: key,
    queryFn: async () => (await api.get(`/api/reconciliations/${id}`)).data,
    staleTime: 0,
  });
  const saved = useMemo(() => new Set(data?.transactions.filter((t) => t.ticked).map((t) => t.id)), [data]);
  const ticked = changed ?? saved;

  const save = async () => {
    const { data: result } = await api.put(`/api/reconciliations/${id}/transactions`, { transactionIds: [...ticked] });
    return result;
  };
  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ['reconciliations'] });
    queryClient.invalidateQueries({ queryKey: ['transactions'] });
  };
  const close = () => {
    queryClient.removeQueries({ queryKey: key });
    refresh();
    onClose();
  };
  const finish = useMutation({
    mutationFn: async () => {
      await save();
      await api.post(`/api/reconciliations/${id}/complete`);
    },
    onSuccess: close,
    onError: () => queryClient.invalidateQueries({ queryKey: key }),
  });
  const later = useMutation({ mutationFn: save, onSuccess: close });
  const remove = useMutation({ mutationFn: async () => api.delete(`/api/reconciliations/${id}`), onSuccess: close });

  if (!data) {
    return error ? (
      <ErrorNote>{describeError(error, "Couldn't load this statement.")}</ErrorNote>
    ) : (
      <p className="font-body text-[13px] text-charcoal-soft">Loading…</p>
    );
  }

  const { reconciliation: r, transactions } = data;
  const open = !r.completedAt;
  const editable = open && canEdit;
  const sum = transactions.reduce((total, t) => total + (ticked.has(t.id) ? cents(t.effect) : 0), 0);
  const left = cents(r.closingBalance) - cents(r.openingBalance) - sum;
  const problem = finish.error ?? later.error ?? remove.error;
  const busy = finish.isPending || later.isPending || remove.isPending;
  const toggle = (ids, on) => {
    const next = new Set(ticked);
    ids.forEach((t) => (on ? next.add(t) : next.delete(t)));
    setChanged(next);
  };
  const allTicked = transactions.length > 0 && transactions.every((t) => ticked.has(t.id));

  return (
    <div className="mc-card p-6">
      <div className="mb-5 flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="font-display text-[17px] font-bold text-charcoal">{r.accountName}</h2>
          <p className="font-body text-[12.5px] text-charcoal-soft">Statement of {formatDay(r.statementDate)}</p>
        </div>
        <button onClick={onClose} className={`${linkButton} text-charcoal-soft`}>
          Back to statements
        </button>
      </div>
      <ErrorNote>{problem && describeError(problem, 'That did not work.')}</ErrorNote>

      <div className="mb-5 grid grid-cols-2 gap-4 lg:grid-cols-4" aria-live="polite">
        {[
          ['Opening Balance', r.openingBalance],
          ['Ticked', sum / 100],
          ['Closing Balance', r.closingBalance],
          ['Still to Explain', left / 100, left === 0 ? 'text-green' : 'text-negative'],
        ].map(([label, value, tone = 'text-charcoal']) => (
          <div key={label}>
            <div className="font-body text-[12px] font-semibold uppercase tracking-wide text-charcoal-soft">{label}</div>
            <div className={`mc-tnum mt-1 font-display text-[19px] font-bold ${tone}`}>{formatMoney(value)}</div>
          </div>
        ))}
      </div>

      {transactions.length > 0 ? (
        <div className="max-h-[520px] overflow-auto">
          <table className="mc-table" style={{ minWidth: '460px' }}>
            <colgroup>
              <col style={{ width: '44px' }} />
              <col style={{ width: '120px' }} />
              <col />
              <col style={{ width: '130px' }} />
            </colgroup>
            <thead>
              <tr>
                <th>
                  {editable && (
                    <input
                      type="checkbox"
                      aria-label="Tick all"
                      checked={allTicked}
                      onChange={(e) => toggle(transactions.map((t) => t.id), e.target.checked)}
                    />
                  )}
                </th>
                <th>Date</th>
                <th>Description</th>
                <th className="text-right">Amount</th>
              </tr>
            </thead>
            <tbody>
              {transactions.map((t) => (
                <tr key={t.id}>
                  <td>
                    <input
                      type="checkbox"
                      aria-label={`${t.name}, ${formatMoney(t.effect)}`}
                      checked={ticked.has(t.id)}
                      disabled={!editable}
                      onChange={(e) => toggle([t.id], e.target.checked)}
                    />
                  </td>
                  <td className="whitespace-nowrap font-body text-[12.5px] text-charcoal-soft">{formatDay(t.date)}</td>
                  <td className="font-body text-[13px] text-charcoal">{t.name}</td>
                  <td className="mc-tnum text-right font-body text-[13px] font-semibold text-charcoal">{formatMoney(t.effect)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="font-body text-[13px] text-charcoal-soft">No transactions up to this date are waiting to be reconciled.</p>
      )}

      {canEdit && (
        <div className="mt-5 flex flex-wrap items-center gap-4">
          {open && (
            <>
              <button onClick={() => finish.mutate()} disabled={busy || left !== 0} className="mc-btn-primary disabled:opacity-40">
                {finish.isPending ? 'Finishing…' : 'Finish'}
              </button>
              <button onClick={() => later.mutate()} disabled={busy} className="mc-btn-secondary">
                Save for Later
              </button>
            </>
          )}
          <button onClick={() => remove.mutate()} disabled={busy} className={`${linkButton} text-negative`}>
            {open ? 'Cancel this reconciliation' : 'Undo this reconciliation'}
          </button>
        </div>
      )}
      {open && left !== 0 && (
        <p className="mt-3 font-body text-[12px] text-charcoal-soft">
          Tick every transaction that appears on your statement. You can finish when nothing is left to explain.
        </p>
      )}
    </div>
  );
}

export default function Reconcile() {
  const { canEdit } = useWorkspace();
  const queryClient = useQueryClient();
  const [openId, setOpenId] = useState(null);
  const { data: statements, error } = useQuery({
    queryKey: ['reconciliations'],
    queryFn: async () => (await api.get('/api/reconciliations')).data.reconciliations,
  });
  const { data: accountsData } = useQuery({
    queryKey: ['accounts'],
    queryFn: async () => (await api.get('/api/accounts')).data,
  });

  return (
    <div className="p-8">
      <h1 className="mb-1 font-display text-2xl font-bold text-charcoal">Reconcile</h1>
      <p className="mb-6 max-w-lg font-body text-[13.5px] text-charcoal-soft">
        Check an account against its statement, so you know nothing is missing or counted twice.
      </p>

      {openId ? (
        <Statement key={openId} id={openId} onClose={() => setOpenId(null)} />
      ) : (
        <>
          {canEdit && statements && (
            <StartForm
              accounts={(accountsData?.accounts ?? []).filter((a) => a.type !== 'asset')}
              statements={statements}
              onStarted={(id) => {
                queryClient.invalidateQueries({ queryKey: ['reconciliations'] });
                setOpenId(id);
              }}
            />
          )}
          <ErrorNote>{error && describeError(error, "Couldn't load your statements.")}</ErrorNote>
          {statements?.length > 0 ? (
            <div className="mc-card overflow-x-auto p-6">
              <table className="mc-table" style={{ minWidth: '560px' }}>
                <thead>
                  <tr>
                    <th>Account</th>
                    <th>Statement</th>
                    <th className="text-right">Closing Balance</th>
                    <th className="pl-6">Status</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {statements.map((s) => (
                    <tr key={s.id}>
                      <td className="font-body text-[13px] text-charcoal">{s.accountName}</td>
                      <td className="font-body text-[13px] text-charcoal-soft">{formatDay(s.statementDate)}</td>
                      <td className="mc-tnum text-right font-body text-[13px] text-charcoal">{formatMoney(s.closingBalance)}</td>
                      <td className="pl-6">
                        {!s.completedAt ? (
                          <span className="mc-chip bg-gold-soft text-charcoal">In progress</span>
                        ) : s.difference === 0 ? (
                          <span className="mc-chip bg-green-soft text-green">Reconciled</span>
                        ) : (
                          // The bank changed a transaction after the statement was finished.
                          <span className="mc-chip bg-coral-soft text-negative">Off by {formatMoney(Math.abs(s.difference))}</span>
                        )}
                      </td>
                      <td className="text-right">
                        <button onClick={() => setOpenId(s.id)} className={`${linkButton} text-charcoal`}>
                          {s.completedAt ? 'View' : 'Continue'}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            statements && <p className="font-body text-[13px] text-charcoal-soft">No statements reconciled yet.</p>
          )}
        </>
      )}
    </div>
  );
}
