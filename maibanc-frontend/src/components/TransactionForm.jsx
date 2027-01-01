import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import api, { describeError } from '../api';
import { localToday, parseTags, storedCategory } from '../format';
import { ErrorNote, Field } from './Form';

/** Adds a transaction, or changes one that no bank reported. */
export default function TransactionForm({ txn, accounts, knownCategories, onDone, onCancel }) {
  const [accountId, setAccountId] = useState(txn?.accountId ?? '');
  const [date, setDate] = useState(txn ? txn.date.slice(0, 10) : localToday());
  const [name, setName] = useState(txn?.name ?? '');
  const [direction, setDirection] = useState(txn?.amount < 0 ? 'in' : 'out');
  const [amount, setAmount] = useState(txn ? String(Math.abs(txn.amount)) : '');
  const [category, setCategory] = useState('');
  const [tags, setTags] = useState('');
  const save = useMutation({
    mutationFn: async () => {
      // The API counts money out as positive.
      const body = { date, name, amount: (direction === 'in' ? -1 : 1) * Math.abs(parseFloat(amount)) };
      return txn
        ? api.patch(`/api/transactions/${txn.id}`, body)
        : api.post('/api/transactions', { ...body, accountId, category: storedCategory(category, knownCategories) || null, tags: parseTags(tags) });
    },
    onSuccess: onDone,
  });
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
      className={`mc-card p-5 ${txn ? 'my-2 bg-cream' : 'mb-6'}`}
    >
      <ErrorNote>{save.error && describeError(save.error, 'Check the date, description and amount.')}</ErrorNote>
      <div className="grid grid-cols-1 items-end gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {!txn && (
          <Field label="Account">
            <select required value={accountId} onChange={(e) => setAccountId(e.target.value)} className="mc-select w-full">
              <option value="">Choose an account</option>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.nickname ?? a.name}
                </option>
              ))}
            </select>
          </Field>
        )}
        <Field label="Date">
          <input required type="date" value={date} onChange={(e) => setDate(e.target.value)} className="mc-input w-full" />
        </Field>
        <Field label="Description">
          <input required maxLength={200} value={name} onChange={(e) => setName(e.target.value)} className="mc-input w-full" />
        </Field>
        <Field label="Direction">
          <select value={direction} onChange={(e) => setDirection(e.target.value)} className="mc-select w-full">
            <option value="out">Money out</option>
            <option value="in">Money in</option>
          </select>
        </Field>
        <Field label="Amount">
          <input required type="number" min="0.01" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" className="mc-input w-full" />
        </Field>
        {!txn && (
          <>
            <Field label="Category">
              <input list="known-categories" maxLength={60} value={category} onChange={(e) => setCategory(e.target.value)} placeholder="Optional" className="mc-input w-full" />
            </Field>
            <Field label="Tags">
              <input value={tags} onChange={(e) => setTags(e.target.value)} placeholder="trip, shared" className="mc-input w-full" />
            </Field>
          </>
        )}
      </div>
      <div className="mt-4 flex items-center gap-4">
        <button type="submit" disabled={save.isPending} className="mc-btn-primary">
          {save.isPending ? 'Saving…' : txn ? 'Save Changes' : 'Add Transaction'}
        </button>
        <button type="button" onClick={onCancel} className="font-body text-[12px] font-semibold text-charcoal-soft hover:underline">
          Cancel
        </button>
      </div>
    </form>
  );
}
