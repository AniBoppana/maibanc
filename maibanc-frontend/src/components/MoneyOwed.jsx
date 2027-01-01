import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useNavigate } from '../App';
import api, { describeError } from '../api';
import { formatDay, formatMoney, localToday } from '../format';
import { ErrorNote, Field, LinkButton, PageHeader } from './Form';

function Side({ title, empty, side, onOpen }) {
  return (
    <section className="mc-card mb-6 p-6">
      <div className="mb-4 flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="font-display text-[15px] font-bold text-charcoal">{title}</h2>
        <span className="mc-tnum font-display text-xl font-bold text-charcoal">{formatMoney(side.total)}</span>
      </div>
      {side.items.length === 0 ? (
        <p className="font-body text-[13px] text-charcoal-soft">{empty}</p>
      ) : (
        <>
          <dl className="mb-5 grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-3 lg:grid-cols-5">
            {side.ages.map((a) => (
              <div key={a.id}>
                <dt className="font-body text-[11.5px] text-charcoal-soft">{a.label}</dt>
                <dd className={`mc-tnum font-body text-[14px] font-semibold ${a.amount > 0 && a.id !== 'current' ? 'text-negative' : 'text-charcoal'}`}>
                  {formatMoney(a.amount)}
                </dd>
              </div>
            ))}
          </dl>
          <ul>
            {side.items.map((i) => (
              <li key={`${i.id}-${i.dueDate}`} className="flex flex-wrap items-center justify-between gap-x-6 gap-y-1 border-t border-line py-3 font-body text-[13px]">
                <span className="min-w-0 text-charcoal">
                  <span className="font-semibold">{i.who}</span>
                  <span className="block text-[12px] text-charcoal-soft">
                    {i.label}, due {formatDay(i.dueDate)}
                    {i.daysLate > 0 && `, ${i.daysLate} day${i.daysLate === 1 ? '' : 's'} late`}
                  </span>
                </span>
                <span className="ml-auto flex items-center gap-4">
                  <span className="mc-tnum text-right font-semibold text-charcoal">
                    {formatMoney(i.balance)}
                    {i.balance < 0 ? (
                      <span className="block text-[12px] font-normal text-charcoal-soft">paid ahead</span>
                    ) : (
                      i.balance < i.total && <span className="block text-[12px] font-normal text-charcoal-soft">of {formatMoney(i.total)}</span>
                    )}
                  </span>
                  <LinkButton tone="text-green" onClick={() => onOpen(i)}>
                    Open
                  </LinkButton>
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

export default function MoneyOwed() {
  const navigate = useNavigate();
  const [asOf, setAsOf] = useState(localToday);
  const { data, error } = useQuery({
    queryKey: ['owed', asOf],
    queryFn: async () => (await api.get('/api/books/owed', { params: { asOf } })).data,
    enabled: Boolean(asOf),
  });
  return (
    <div className="p-8">
      <PageHeader
        title="Money Owed"
        actions={
          <Field label="As Of">
            <input type="date" value={asOf} onChange={(e) => setAsOf(e.target.value)} className="mc-input" />
          </Field>
        }
      >
        Unpaid invoices and bills, by how late they are. Bills count once they have a bill date.
      </PageHeader>
      <ErrorNote>{error && describeError(error, "Couldn't load what is owed.")}</ErrorNote>
      {data && (
        <>
          <Side title="Owed to You" empty="No unpaid invoices." side={data.receivable} onOpen={(i) => navigate('invoices', { invoiceId: i.id })} />
          <Side title="You Owe" empty="No unpaid bills with a bill date." side={data.payable} onOpen={() => navigate('bills')} />
        </>
      )}
    </div>
  );
}
