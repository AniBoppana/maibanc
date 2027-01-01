import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import api, { describeError } from '../api';
import { formatDay, formatMoney, localToday } from '../format';
import { useWorkspace } from '../workspace';
import { ErrorNote, Field, LinkButton } from './Form';
import InvoiceForm from './InvoiceForm';
import MatchPicker from './MatchPicker';

const STATUS = {
  draft: ['Draft', 'bg-cream text-charcoal-soft'],
  sent: ['Sent', 'bg-blue-soft text-blue'],
  partly_paid: ['Partly paid', 'bg-gold-soft text-charcoal'],
  paid: ['Paid', 'bg-green-soft text-green'],
  overdue: ['Overdue', 'bg-coral-soft text-negative'],
  void: ['Void', 'bg-cream text-charcoal-soft'],
  accepted: ['Accepted', 'bg-green-soft text-green'],
  declined: ['Declined', 'bg-coral-soft text-negative'],
  expired: ['Expired', 'bg-gold-soft text-charcoal'],
};
export function StatusChip({ status }) {
  const [label, tone] = STATUS[status];
  return <span className={`mc-chip font-body ${tone}`}>{label}</span>;
}
const REPEATS = { weekly: 'Every week', biweekly: 'Every 2 weeks', monthly: 'Every month', quarterly: 'Every 3 months', yearly: 'Every year' };

/** The page the client gets. Printing shows only this. */
function Paper({ invoice, settings }) {
  const isEstimate = invoice.kind === 'estimate';
  const row = (label, amount, strong) => (
    <div key={label} className={`flex justify-between gap-6 ${strong ? 'border-t border-line pt-2 font-display text-lg font-bold' : ''}`}>
      <dt>{label}</dt>
      <dd className="mc-tnum">{formatMoney(amount)}</dd>
    </div>
  );
  return (
    <article className="mc-paper mc-card mb-6 p-6 font-body text-[13.5px] text-charcoal sm:p-10">
      <div className="flex flex-wrap items-start justify-between gap-6">
        <div>
          <div className="font-display text-xl font-bold">{settings.displayName || settings.workspaceName}</div>
          {settings.details && <div className="mt-1 whitespace-pre-line text-[12.5px] text-charcoal-soft">{settings.details}</div>}
        </div>
        <div className="sm:text-right">
          <h1 className="font-display text-xl font-bold">{isEstimate ? 'Estimate' : 'Invoice'}</h1>
          <div className="text-charcoal-soft">{invoice.number}</div>
          {invoice.status === 'void' && <div className="font-bold text-negative">VOID</div>}
        </div>
      </div>
      <div className="mt-8 flex flex-wrap justify-between gap-6">
        <div>
          <div className="text-[11.5px] font-semibold uppercase tracking-wide text-charcoal-soft">{isEstimate ? 'For' : 'Bill To'}</div>
          <div className="mt-1 font-semibold">{invoice.contact.name}</div>
          {invoice.contact.address && <div className="whitespace-pre-line text-[12.5px]">{invoice.contact.address}</div>}
          {invoice.contact.email && <div className="text-[12.5px]">{invoice.contact.email}</div>}
        </div>
        <dl className="space-y-1">
          <div className="flex justify-between gap-6">
            <dt className="text-charcoal-soft">Date</dt>
            <dd>{formatDay(invoice.issueDate)}</dd>
          </div>
          <div className="flex justify-between gap-6">
            <dt className="text-charcoal-soft">{isEstimate ? 'Valid until' : 'Due'}</dt>
            <dd className="font-semibold">{formatDay(invoice.dueDate)}</dd>
          </div>
        </dl>
      </div>
      <table className="mc-lines mt-8 w-full text-left">
        <thead>
          <tr>
            <th>Description</th>
            <th className="text-right">Qty</th>
            <th className="text-right">Price</th>
            <th className="text-right">Amount</th>
          </tr>
        </thead>
        <tbody>
          {invoice.lines.map((l, i) => (
            <tr key={i}>
              <td className="break-words">{l.description}</td>
              <td className="mc-tnum text-right">{l.quantity}</td>
              <td className="mc-tnum text-right">{l.unitPrice.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 })}</td>
              <td className="mc-tnum text-right">{formatMoney(l.amount)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <dl className="ml-auto mt-6 w-full space-y-1.5 sm:w-72">
        {(invoice.discount > 0 || invoice.tax > 0) && row('Subtotal', invoice.subtotal)}
        {invoice.discount > 0 && row(invoice.discountType === 'percent' ? `Discount (${invoice.discountValue}%)` : 'Discount', -invoice.discount)}
        {invoice.tax > 0 && row(`${invoice.taxName} (${invoice.taxRate}%)`, invoice.tax)}
        {invoice.paid > 0 && row('Total', invoice.total)}
        {invoice.paid > 0 && row('Paid', -invoice.paid)}
        {row(invoice.paid > 0 ? 'Still Due' : isEstimate ? 'Total' : 'Total Due', invoice.balance, true)}
      </dl>
      {(invoice.notes || (!isEstimate && settings.paymentNote)) && (
        <div className="mt-8 space-y-3 border-t border-line pt-5 text-[12.5px]">
          {invoice.notes && <p className="whitespace-pre-line">{invoice.notes}</p>}
          {!isEstimate && settings.paymentNote && <p className="whitespace-pre-line">{settings.paymentNote}</p>}
        </div>
      )}
    </article>
  );
}

function RecordPayment({ invoice, act, onClose }) {
  const [how, setHow] = useState('match'); // 'match' | 'record'
  const [amount, setAmount] = useState(String(invoice.balance));
  const [paidOn, setPaidOn] = useState(localToday);
  const [accountId, setAccountId] = useState('');
  const { data } = useQuery({ queryKey: ['accounts'], queryFn: async () => (await api.get('/api/accounts')).data });
  const byHand = (data?.accounts ?? []).filter((a) => a.type === 'depository' && a.item?.status === 'manual');
  const pay = (body) => act.mutate({ method: 'post', path: '/payments', body });
  return (
    <div className="mt-4 border-t border-line pt-4">
      <div className="mb-4 flex flex-wrap gap-4 font-body text-[13px] text-charcoal">
        <label className="flex items-center gap-2">
          <input type="radio" checked={how === 'match'} onChange={() => setHow('match')} /> It is in my bank transactions
        </label>
        <label className="flex items-center gap-2">
          <input type="radio" checked={how === 'record'} onChange={() => setHow('record')} /> It isn't there, or not yet
        </label>
      </div>
      {how === 'match' ? (
        <>
          <MatchPicker url={`/api/invoices/${invoice.id}/matches`} pending={act.isPending} onPick={(t) => pay({ transactionId: t.id })} />
          <p className="mt-2 font-body text-[12px] text-charcoal-soft">
            A matched payment and its bank transaction count once. A larger deposit can also pay other invoices.
          </p>
        </>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            pay({ amount: parseFloat(amount), paidOn, ...(accountId ? { accountId } : {}) });
          }}
          className="flex flex-wrap items-end gap-4"
        >
          <Field label="Amount">
            <input required type="number" min="0.01" max={invoice.balance} step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} className="mc-input w-32" />
          </Field>
          <Field label="Received On">
            <input required type="date" value={paidOn} onChange={(e) => setPaidOn(e.target.value)} className="mc-input" />
          </Field>
          <Field label="Put Into">
            <select value={accountId} onChange={(e) => setAccountId(e.target.value)} className="mc-select">
              <option value="">My bank, I'll match it later</option>
              {byHand.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.nickname ?? a.name}
                </option>
              ))}
            </select>
          </Field>
          <button type="submit" disabled={act.isPending} className="mc-btn-primary">
            Record Payment
          </button>
        </form>
      )}
      <LinkButton tone="text-charcoal-soft" className="mt-3" onClick={onClose}>
        Cancel
      </LinkButton>
    </div>
  );
}

function Payments({ invoice, act, canEdit }) {
  const [matching, setMatching] = useState(null);
  if (invoice.payments.length === 0) return null;
  return (
    <ul className="mt-4 border-t border-line pt-1">
      {invoice.payments.map((p) => (
        <li key={p.id} className="border-b border-line py-3 font-body text-[13px] last:border-0">
          <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-1">
            <span className="text-charcoal">
              <span className="mc-tnum font-semibold">{formatMoney(p.amount)}</span> on {formatDay(p.paidOn)}
              <span className="block text-[12px] text-charcoal-soft">
                {p.transaction ? `${p.transaction.name}, ${p.transaction.account}` : 'Not matched to a bank transaction'}
              </span>
            </span>
            {canEdit && (
              <span className="flex gap-4">
                {p.transaction && !p.addedTransaction && (
                  <LinkButton disabled={act.isPending} onClick={() => act.mutate({ method: 'patch', path: `/payments/${p.id}`, body: { transactionId: null } })}>
                    Unmatch
                  </LinkButton>
                )}
                {!p.transaction && (
                  <LinkButton tone="text-green" onClick={() => setMatching(matching === p.id ? null : p.id)}>
                    Match
                  </LinkButton>
                )}
                <LinkButton tone="text-negative" disabled={act.isPending} onClick={() => act.mutate({ method: 'delete', path: `/payments/${p.id}` })}>
                  Remove
                </LinkButton>
              </span>
            )}
          </div>
          {matching === p.id && (
            <div className="mt-3">
              <MatchPicker
                url={`/api/invoices/${invoice.id}/matches?payment=${p.id}`}
                pending={act.isPending}
                onPick={(t) => act.mutate({ method: 'patch', path: `/payments/${p.id}`, body: { transactionId: t.id } })}
              />
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}

function Repeat({ invoice, act, onClose }) {
  const [frequency, setFrequency] = useState(invoice.repeat?.frequency ?? 'monthly');
  const [nextDate, setNextDate] = useState(invoice.repeat?.nextDate ?? '');
  const [endDate, setEndDate] = useState(invoice.repeat?.endDate ?? '');
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        act.mutate({ method: 'put', path: '/repeat', body: { frequency, nextDate, endDate: endDate || null } });
      }}
      className="mt-4 flex flex-wrap items-end gap-4 border-t border-line pt-4"
    >
      <Field label="Make a Copy">
        <select value={frequency} onChange={(e) => setFrequency(e.target.value)} className="mc-select">
          {Object.entries(REPEATS).map(([id, label]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Next One">
        <input required type="date" value={nextDate} onChange={(e) => setNextDate(e.target.value)} className="mc-input" />
      </Field>
      <Field label="Stop After (Optional)">
        <input type="date" min={nextDate} value={endDate} onChange={(e) => setEndDate(e.target.value)} className="mc-input" />
      </Field>
      <button type="submit" disabled={act.isPending} className="mc-btn-primary">
        Save
      </button>
      {invoice.repeat && (
        <LinkButton tone="text-negative" className="pb-2.5" onClick={() => act.mutate({ method: 'delete', path: '/repeat' })}>
          Stop Repeating
        </LinkButton>
      )}
      <LinkButton tone="text-charcoal-soft" className="pb-2.5" onClick={onClose}>
        Cancel
      </LinkButton>
      <p className="w-full font-body text-[12px] text-charcoal-soft">Each copy is a draft for you to check and send. The dashboard tells you when one is ready.</p>
    </form>
  );
}

export default function InvoiceView({ id, onBack, onOpen, onCopy }) {
  const { canEdit } = useWorkspace();
  const queryClient = useQueryClient();
  const [mode, setMode] = useState(null); // 'edit' | 'pay' | 'repeat' | 'delete'
  const { data, error } = useQuery({
    queryKey: ['invoice', id],
    queryFn: async () => (await api.get(`/api/invoices/${id}`)).data,
  });
  const act = useMutation({
    mutationFn: async ({ method, path, body }) =>
      method === 'delete' ? api.delete(`/api/invoices/${id}${path}`) : api[method](`/api/invoices/${id}${path}`, body),
    onSuccess: async (res, { method, path }) => {
      setMode(null);
      if (method === 'delete' && path === '') onBack();
      await queryClient.invalidateQueries();
      if (path === '/convert') onOpen(res.data.invoice.id);
    },
  });
  const back = (
    <LinkButton tone="text-charcoal-soft" className="no-print mb-4" onClick={onBack}>
      Back to the list
    </LinkButton>
  );
  if (error) {
    return (
      <div className="p-10">
        {back}
        <ErrorNote>{describeError(error, "Couldn't load this invoice.")}</ErrorNote>
      </div>
    );
  }
  if (!data) return <div className="p-10 font-body text-sm text-charcoal-soft">Loading…</div>;

  const { invoice, settings } = data;
  const isEstimate = invoice.kind === 'estimate';
  const setStatus = (status) => act.mutate({ method: 'post', path: '/status', body: { status } });
  const toggle = (next) => setMode(mode === next ? null : next);
  const counts = !isEstimate && !['draft', 'void'].includes(invoice.status);
  const deletable = isEstimate || invoice.status === 'draft';

  return (
    <div className="p-10">
      {back}
      {mode === 'edit' ? (
        <InvoiceForm kind={invoice.kind} settings={settings} source={invoice} invoiceId={id} onSaved={() => setMode(null)} onCancel={() => setMode(null)} />
      ) : (
        <>
          <div className="no-print mc-card mb-6 p-5">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="flex flex-wrap items-center gap-2 font-display text-[15px] font-bold text-charcoal">
                {invoice.number}
                <StatusChip status={invoice.status} />
                {invoice.repeat && (
                  <span className="font-body text-[12px] font-normal text-charcoal-soft">
                    {REPEATS[invoice.repeat.frequency]}, next {formatDay(invoice.repeat.nextDate)}
                  </span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <button onClick={() => window.print()} className="mc-btn-secondary">
                  Print or Save PDF
                </button>
                {canEdit && invoice.status === 'draft' && (
                  <button onClick={() => setStatus('sent')} disabled={act.isPending} className="mc-btn-primary">
                    Mark as Sent
                  </button>
                )}
                {canEdit && counts && invoice.balance > 0 && (
                  <button onClick={() => toggle('pay')} className="mc-btn-primary">
                    Record Payment
                  </button>
                )}
                {canEdit && isEstimate && invoice.madeInto.length === 0 && invoice.status !== 'draft' && (
                  <button onClick={() => act.mutate({ method: 'post', path: '/convert' })} disabled={act.isPending} className="mc-btn-primary">
                    Make an Invoice
                  </button>
                )}
              </div>
            </div>
            {act.error && <div className="mt-4"><ErrorNote>{describeError(act.error, 'That did not work.')}</ErrorNote></div>}
            {canEdit && (
              <div className="mt-4 flex flex-wrap gap-4">
                {invoice.status !== 'void' && <LinkButton onClick={() => setMode('edit')}>Edit</LinkButton>}
                <LinkButton onClick={() => onCopy(invoice)}>Copy</LinkButton>
                {!isEstimate && invoice.status !== 'void' && (
                  <LinkButton onClick={() => toggle('repeat')}>{invoice.repeat ? 'Change Repeating' : 'Repeat'}</LinkButton>
                )}
                {isEstimate && ['sent', 'expired', 'declined'].includes(invoice.status) && <LinkButton onClick={() => setStatus('accepted')}>Mark Accepted</LinkButton>}
                {isEstimate && ['sent', 'expired'].includes(invoice.status) && <LinkButton onClick={() => setStatus('declined')}>Mark Declined</LinkButton>}
                {((counts && invoice.paid === 0) || invoice.status === 'void') && <LinkButton onClick={() => setStatus('draft')}>Back to Draft</LinkButton>}
                {counts && invoice.paid === 0 && (
                  <LinkButton tone="text-negative" onClick={() => setStatus('void')}>
                    Make Void
                  </LinkButton>
                )}
                {deletable && (
                  <LinkButton tone="text-negative" disabled={act.isPending} onClick={() => (mode === 'delete' ? act.mutate({ method: 'delete', path: '' }) : setMode('delete'))}>
                    {mode === 'delete' ? 'Delete for good?' : 'Delete'}
                  </LinkButton>
                )}
              </div>
            )}
            {(invoice.fromEstimate || invoice.madeInto.length > 0) && (
              <p className="mt-3 font-body text-[12.5px] text-charcoal-soft">
                {invoice.fromEstimate ? 'Made from estimate ' : 'Made into invoice '}
                {(invoice.fromEstimate ? [invoice.fromEstimate] : invoice.madeInto).map((i) => (
                  <LinkButton key={i.id} tone="text-green" className="mr-2" onClick={() => onOpen(i.id)}>
                    {i.number}
                  </LinkButton>
                ))}
              </p>
            )}
            {mode === 'pay' && <RecordPayment invoice={invoice} act={act} onClose={() => setMode(null)} />}
            {mode === 'repeat' && <Repeat invoice={invoice} act={act} onClose={() => setMode(null)} />}
            <Payments invoice={invoice} act={act} canEdit={canEdit} />
          </div>
          <Paper invoice={invoice} settings={settings} />
        </>
      )}
    </div>
  );
}
