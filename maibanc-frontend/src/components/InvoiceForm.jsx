import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import api, { describeError } from '../api';
import { formatMoney, localToday } from '../format';
import { ContactForm } from './Contacts';
import { ErrorNote, Field, LinkButton } from './Form';

const NEW_LINE = { description: '', quantity: '1', unitPrice: '', taxable: true };
const addDays = (day, days) => new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const cents = (n) => Math.round(n * 100 + Math.sign(n) * 1e-6) / 100;

/** What the server will work out, shown while typing. The server's own figures are the ones saved. */
function preview({ lines, taxRate, discountType, discountValue }) {
  const amounts = lines.map((l) => cents((parseFloat(l.quantity) || 0) * (parseFloat(l.unitPrice) || 0)));
  const subtotal = cents(amounts.reduce((a, b) => a + b, 0));
  const off = parseFloat(discountValue) || 0;
  const discount = discountType === 'percent' ? cents((subtotal * off) / 100) : discountType === 'amount' ? cents(off) : 0;
  const taxed = cents(amounts.reduce((a, b, i) => a + (lines[i].taxable ? b : 0), 0));
  const base = taxed - (subtotal > 0 ? cents((discount * taxed) / subtotal) : 0);
  const tax = Math.max(0, cents((base * (parseFloat(taxRate) || 0)) / 100));
  return { amounts, subtotal, discount, tax, total: cents(subtotal - discount + tax) };
}

/** The values to start the form from: an existing invoice, or the usual settings. */
function startingValues(source, settings) {
  const issueDate = source?.issueDate ?? localToday();
  return {
    contactId: source?.contact.id ?? '',
    number: source?.number ?? '',
    issueDate,
    dueDate: source?.dueDate ?? addDays(issueDate, settings.dueDays),
    category: source?.category ?? 'Sales',
    taxName: source?.taxName ?? settings.taxName,
    taxRate: String(source?.taxRate ?? settings.taxRate),
    discountType: source?.discountType ?? '',
    discountValue: source?.discountValue ? String(source.discountValue) : '',
    notes: source?.notes ?? '',
    lines: source?.lines.map((l) => ({ ...l, quantity: String(l.quantity), unitPrice: String(l.unitPrice) })) ?? [NEW_LINE],
  };
}

/** `source` fills the form; with `invoiceId` it is that invoice being changed, otherwise a new one. */
export default function InvoiceForm({ kind, settings, source, invoiceId, onSaved, onCancel }) {
  const queryClient = useQueryClient();
  const [form, setForm] = useState(() => startingValues(source, settings));
  const [addingClient, setAddingClient] = useState(false);
  const { data: contacts } = useQuery({
    queryKey: ['contacts'],
    queryFn: async () => (await api.get('/api/contacts')).data.contacts,
  });
  const clients = (contacts ?? []).filter((c) => (c.isClient && !c.archived) || c.id === form.contactId);
  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value }));
  const setLine = (index, changes) => setForm((f) => ({ ...f, lines: f.lines.map((l, i) => (i === index ? { ...l, ...changes } : l)) }));
  const sums = preview(form);
  const isEstimate = kind === 'estimate';

  const save = useMutation({
    mutationFn: async () => {
      const body = {
        contactId: form.contactId,
        issueDate: form.issueDate,
        dueDate: form.dueDate,
        category: form.category.trim() || 'Sales',
        taxName: form.taxName.trim() || 'Sales tax',
        taxRate: parseFloat(form.taxRate) || 0,
        discountType: form.discountType || null,
        discountValue: form.discountType ? parseFloat(form.discountValue) || 0 : 0,
        notes: form.notes,
        lines: form.lines.map((l) => ({ description: l.description, quantity: parseFloat(l.quantity), unitPrice: parseFloat(l.unitPrice), taxable: l.taxable })),
        ...(form.number.trim() ? { number: form.number } : {}),
      };
      const res = invoiceId ? await api.put(`/api/invoices/${invoiceId}`, body) : await api.post('/api/invoices', { ...body, kind });
      return res.data.invoice.id;
    },
    onSuccess: (id) => {
      queryClient.invalidateQueries();
      onSaved(id);
    },
  });

  if (addingClient) {
    return (
      <ContactForm
        onDone={(contact) => {
          queryClient.invalidateQueries({ queryKey: ['contacts'] });
          setForm((f) => ({ ...f, contactId: contact.id }));
          setAddingClient(false);
        }}
        onCancel={() => setAddingClient(false)}
      />
    );
  }
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
      className="mc-card mb-6 p-5"
    >
      <ErrorNote>{save.error && describeError(save.error, 'Check the client, the dates and the lines.')}</ErrorNote>
      <div className="grid grid-cols-1 items-start gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div>
          <Field label="Client">
            <select required value={form.contactId} onChange={set('contactId')} className="mc-select w-full">
              <option value="">Choose…</option>
              {clients.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </Field>
          <LinkButton tone="text-green" className="mt-1.5" onClick={() => setAddingClient(true)}>
            Add a client
          </LinkButton>
        </div>
        <Field label="Number">
          <input value={form.number} onChange={set('number')} maxLength={40} placeholder="Next in order" className="mc-input w-full" />
        </Field>
        <Field label="Date">
          <input required type="date" value={form.issueDate} onChange={set('issueDate')} className="mc-input w-full" />
        </Field>
        <Field label={isEstimate ? 'Valid Until' : 'Due'}>
          <input required type="date" min={form.issueDate} value={form.dueDate} onChange={set('dueDate')} className="mc-input w-full" />
        </Field>
      </div>

      <h2 className="mb-3 mt-6 font-display text-[15px] font-bold text-charcoal">Lines</h2>
      <div className="space-y-4">
        {form.lines.map((l, i) => (
          <div key={i} className="flex flex-wrap items-end gap-3 border-b border-line pb-4">
            <Field label="Description" className="min-w-48 flex-[1_1_16rem]">
              <input required maxLength={500} value={l.description} onChange={(e) => setLine(i, { description: e.target.value })} className="mc-input w-full" />
            </Field>
            <Field label="Quantity" className="w-24">
              <input required type="number" step="any" value={l.quantity} onChange={(e) => setLine(i, { quantity: e.target.value })} className="mc-input w-full" />
            </Field>
            <Field label="Price" className="w-28">
              <input required type="number" step="any" value={l.unitPrice} onChange={(e) => setLine(i, { unitPrice: e.target.value })} className="mc-input w-full" />
            </Field>
            {parseFloat(form.taxRate) > 0 && (
              <label className="flex items-center gap-2 pb-2.5 font-body text-[12.5px] text-charcoal">
                <input type="checkbox" checked={l.taxable} onChange={(e) => setLine(i, { taxable: e.target.checked })} /> Taxed
              </label>
            )}
            <span className="mc-tnum ml-auto pb-2.5 font-body text-[13.5px] font-semibold text-charcoal">{formatMoney(sums.amounts[i])}</span>
            {form.lines.length > 1 && (
              <LinkButton
                tone="text-negative"
                className="pb-3"
                aria-label={`Remove line ${i + 1}`}
                onClick={() => setForm((f) => ({ ...f, lines: f.lines.filter((_, n) => n !== i) }))}
              >
                Remove
              </LinkButton>
            )}
          </div>
        ))}
      </div>
      <LinkButton tone="text-green" className="mt-3" onClick={() => setForm((f) => ({ ...f, lines: [...f.lines, NEW_LINE] }))}>
        Add a line
      </LinkButton>

      <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div className="grid grid-cols-1 content-start gap-4 sm:grid-cols-2">
          <Field label="Discount">
            <select value={form.discountType} onChange={set('discountType')} className="mc-select w-full">
              <option value="">None</option>
              <option value="percent">Percent</option>
              <option value="amount">Amount</option>
            </select>
          </Field>
          {form.discountType ? (
            <Field label={form.discountType === 'percent' ? 'Percent Off' : 'Amount Off'}>
              <input type="number" min="0" step="any" value={form.discountValue} onChange={set('discountValue')} className="mc-input w-full" />
            </Field>
          ) : (
            <span className="hidden sm:block" />
          )}
          <Field label="Tax Rate (%)">
            <input type="number" min="0" max="100" step="any" value={form.taxRate} onChange={set('taxRate')} className="mc-input w-full" />
          </Field>
          <Field label="Tax Name">
            <input maxLength={40} value={form.taxName} onChange={set('taxName')} className="mc-input w-full" />
          </Field>
          <Field label="Income Category">
            <input maxLength={60} value={form.category} onChange={set('category')} className="mc-input w-full" />
          </Field>
          <Field label="Note to the Client" className="sm:col-span-2">
            <textarea rows={2} maxLength={2000} value={form.notes} onChange={set('notes')} className="mc-input w-full" />
          </Field>
        </div>
        <dl className="mc-tnum w-full space-y-1.5 self-end justify-self-end font-body text-[13.5px] text-charcoal sm:w-64">
          {[
            ['Subtotal', sums.subtotal],
            sums.discount > 0 && ['Discount', -sums.discount],
            sums.tax > 0 && [form.taxName, sums.tax],
          ]
            .filter(Boolean)
            .map(([label, amount]) => (
              <div key={label} className="flex justify-between gap-4">
                <dt className="text-charcoal-soft">{label}</dt>
                <dd>{formatMoney(amount)}</dd>
              </div>
            ))}
          <div className="flex justify-between gap-4 border-t border-line pt-2 font-display text-lg font-bold">
            <dt>Total</dt>
            <dd>{formatMoney(sums.total)}</dd>
          </div>
        </dl>
      </div>

      <div className="mt-6 flex items-center gap-4">
        <button type="submit" disabled={save.isPending} className="mc-btn-primary">
          {save.isPending ? 'Saving…' : invoiceId ? 'Save Changes' : 'Save Draft'}
        </button>
        <LinkButton tone="text-charcoal-soft" onClick={onCancel}>
          Cancel
        </LinkButton>
      </div>
    </form>
  );
}
