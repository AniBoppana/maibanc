import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import api, { describeError } from '../api';
import { useWorkspace } from '../workspace';
import { ErrorNote, Field } from './Form';

const TYPES = {
  depository: 'Cash or bank account',
  credit: 'Credit card',
  loan: 'Loan or mortgage',
  investment: 'Investment',
  asset: 'Home, vehicle or other asset',
};
const BALANCE_LABEL = { credit: 'Amount Owed', loan: 'Amount Owed', asset: 'Value Today' };

export function AddManualAccount({ onAdded }) {
  const queryClient = useQueryClient();
  const [name, setName] = useState('');
  const [type, setType] = useState('depository');
  const [balance, setBalance] = useState('');
  const add = useMutation({
    mutationFn: async () => api.post('/api/accounts', { name, type, currentBalance: parseFloat(balance) }),
    onSuccess: () => {
      queryClient.invalidateQueries();
      setName('');
      setBalance('');
      onAdded();
    },
  });
  return (
    <div className="mc-card mb-10 p-6">
      <h2 className="mb-1 font-display text-[15px] font-bold text-charcoal">Add an Account by Hand</h2>
      <p className="mb-4 font-body text-[12.5px] text-charcoal-soft">
        For cash, a private loan, or things you own. You keep its balance up to date.
      </p>
      <ErrorNote>{add.error && describeError(add.error, 'Enter a name and a balance.')}</ErrorNote>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          add.mutate();
        }}
        className="flex flex-wrap items-end gap-4"
      >
        <Field label="Name">
          <input required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} placeholder="Cash" className="mc-input w-48" />
        </Field>
        <Field label="Type">
          <select value={type} onChange={(e) => setType(e.target.value)} className="mc-select">
            {Object.entries(TYPES).map(([id, label]) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </select>
        </Field>
        <Field label={BALANCE_LABEL[type] ?? 'Balance'}>
          <input required type="number" step="0.01" value={balance} onChange={(e) => setBalance(e.target.value)} placeholder="0.00" className="mc-input w-36" />
        </Field>
        <button type="submit" disabled={add.isPending} className="mc-btn-primary">
          {add.isPending ? 'Adding…' : 'Add Account'}
        </button>
      </form>
    </div>
  );
}

/** Balance editing and deletion, for accounts no bank keeps up to date. */
export function ManualAccountActions({ account }) {
  const { canEdit, isOwner } = useWorkspace();
  const queryClient = useQueryClient();
  const [mode, setMode] = useState(null); // 'balance' | 'delete'
  const [balance, setBalance] = useState('');
  const change = useMutation({
    mutationFn: async (remove) =>
      remove ? api.delete(`/api/accounts/${account.id}`) : api.patch(`/api/accounts/${account.id}`, { currentBalance: parseFloat(balance) }),
    onSuccess: () => {
      setMode(null);
      queryClient.invalidateQueries();
    },
  });
  if (!canEdit) return null;
  const link = 'font-body text-[11.5px] font-semibold hover:underline disabled:opacity-50';
  const cancel = (
    <button type="button" onClick={() => setMode(null)} className={`${link} text-charcoal-soft`}>
      Cancel
    </button>
  );
  return (
    <div className="mt-1">
      {mode === 'balance' ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            change.mutate(false);
          }}
          className="flex items-center gap-3"
        >
          <input
            autoFocus
            required
            type="number"
            step="0.01"
            aria-label={`Balance of ${account.nickname ?? account.name}`}
            value={balance}
            onChange={(e) => setBalance(e.target.value)}
            className="mc-input w-32 py-1 text-[12px]"
          />
          <button type="submit" disabled={change.isPending} className={`${link} text-green`}>
            Save
          </button>
          {cancel}
        </form>
      ) : mode === 'delete' ? (
        <div className="flex flex-wrap items-center gap-3">
          <button onClick={() => change.mutate(true)} disabled={change.isPending} className={`${link} text-negative`}>
            Delete with all its transactions
          </button>
          {cancel}
        </div>
      ) : (
        <div className="flex gap-3">
          <button
            onClick={() => {
              setBalance(account.currentBalance === null ? '' : String(account.currentBalance));
              setMode('balance');
            }}
            className={`${link} text-charcoal-soft`}
          >
            Update balance
          </button>
          {isOwner && (
            <button onClick={() => setMode('delete')} className={`${link} text-negative`}>
              Delete
            </button>
          )}
        </div>
      )}
      {change.error && <p className="mt-1 font-body text-[11.5px] text-negative">{describeError(change.error, 'That did not work.')}</p>}
    </div>
  );
}
