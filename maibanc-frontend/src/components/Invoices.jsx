import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import api, { describeError } from '../api';
import { formatDay, formatMoney } from '../format';
import { useWorkspace } from '../workspace';
import { ErrorNote, Field, PageHeader, Tabs } from './Form';
import InvoiceForm from './InvoiceForm';
import InvoiceView, { StatusChip } from './InvoiceView';

function InvoiceSettings({ settings, canEdit }) {
  const queryClient = useQueryClient();
  const [form, setForm] = useState(() =>
    Object.fromEntries(Object.entries(settings).filter(([k]) => k !== 'workspaceName').map(([k, v]) => [k, v === null ? '' : String(v)]))
  );
  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value }));
  const save = useMutation({
    mutationFn: async () => {
      const numbers = Object.fromEntries(['nextInvoice', 'nextEstimate', 'dueDays', 'taxRate'].map((k) => [k, Number(form[k])]));
      return api.put('/api/invoices/settings', { ...form, ...numbers });
    },
    onSuccess: () => queryClient.invalidateQueries(),
  });
  const text = (key, label, props = {}) => (
    <Field label={label}>
      <input value={form[key]} onChange={set(key)} className="mc-input w-full" {...props} />
    </Field>
  );
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
      className="mc-card p-5"
    >
      <ErrorNote>{save.error && describeError(save.error, 'Check the numbers.')}</ErrorNote>
      <fieldset disabled={!canEdit} className="grid grid-cols-1 items-start gap-4 sm:grid-cols-2">
        {text('displayName', 'Name on Invoices', { placeholder: settings.workspaceName, maxLength: 120 })}
        {text('dueDays', 'Days to Pay', { type: 'number', min: 0, max: 365, required: true })}
        <Field label="Your Address and Contact Details">
          <textarea rows={4} maxLength={1000} value={form.details} onChange={set('details')} className="mc-input w-full" />
        </Field>
        <Field label="How to Pay You">
          <textarea rows={4} maxLength={1000} value={form.paymentNote} onChange={set('paymentNote')} className="mc-input w-full" />
        </Field>
        {text('taxName', 'Tax Name', { maxLength: 40, required: true })}
        {text('taxRate', 'Usual Tax Rate (%)', { type: 'number', min: 0, max: 100, step: 'any', required: true })}
        {text('invoicePrefix', 'Invoice Numbers Start With', { maxLength: 20 })}
        {text('nextInvoice', 'Next Invoice Number', { type: 'number', min: 1, required: true })}
        {text('estimatePrefix', 'Estimate Numbers Start With', { maxLength: 20 })}
        {text('nextEstimate', 'Next Estimate Number', { type: 'number', min: 1, required: true })}
      </fieldset>
      {canEdit && (
        <div className="mt-4 flex items-center gap-4">
          <button type="submit" disabled={save.isPending} className="mc-btn-primary">
            {save.isPending ? 'Saving…' : 'Save Settings'}
          </button>
          {save.isSuccess && <span className="mc-chip bg-green-soft text-green">Saved</span>}
        </div>
      )}
    </form>
  );
}

export default function Invoices({ params }) {
  const { canEdit } = useWorkspace();
  const [tab, setTab] = useState('invoice'); // 'invoice' | 'estimate' | 'settings'
  const [openId, setOpenId] = useState(params?.invoiceId ?? null);
  const [drafting, setDrafting] = useState(null); // { source? }
  const kind = tab === 'estimate' ? 'estimate' : 'invoice';

  const { data, isLoading, error } = useQuery({
    queryKey: ['invoices', kind],
    queryFn: async () => (await api.get(`/api/invoices?kind=${kind}`)).data.invoices,
  });
  const { data: settings } = useQuery({
    queryKey: ['invoices', 'settings'],
    queryFn: async () => (await api.get('/api/invoices/settings')).data.settings,
  });

  if (openId) {
    return (
      <InvoiceView
        key={openId}
        id={openId}
        onBack={() => setOpenId(null)}
        onOpen={setOpenId}
        onCopy={(source) => {
          setOpenId(null);
          setTab(source.kind);
          setDrafting({ source: { ...source, number: '', issueDate: undefined, dueDate: undefined } });
        }}
      />
    );
  }
  return (
    <div className="p-8">
      <PageHeader
        title="Invoices & Estimates"
        actions={
          canEdit && settings && tab !== 'settings' && !drafting && (
            <button onClick={() => setDrafting({})} className="mc-btn-primary">
              New {kind === 'estimate' ? 'Estimate' : 'Invoice'}
            </button>
          )
        }
      >
        Write it here, print it or save it as a PDF, and send it yourself. Then mark it sent and record what is paid.
      </PageHeader>
      <Tabs
        tabs={[['invoice', 'Invoices'], ['estimate', 'Estimates'], ['settings', 'Settings']]}
        value={tab}
        onChange={(next) => {
          setTab(next);
          setDrafting(null);
        }}
      />
      {tab === 'settings' ? (
        settings && <InvoiceSettings settings={settings} canEdit={canEdit} />
      ) : drafting && settings ? (
        <InvoiceForm
          key={kind}
          kind={kind}
          settings={settings}
          source={drafting.source}
          onSaved={(id) => {
            setDrafting(null);
            setOpenId(id);
          }}
          onCancel={() => setDrafting(null)}
        />
      ) : isLoading ? (
        <p className="font-body text-[13px] text-charcoal-soft">Loading…</p>
      ) : error ? (
        <ErrorNote>{describeError(error, "Couldn't load your invoices.")}</ErrorNote>
      ) : data.length === 0 ? (
        <p className="font-body text-[13px] text-charcoal-soft">No {kind}s yet.</p>
      ) : (
        <ul className="mc-card overflow-hidden">
          {data.map((i) => (
            <li key={i.id} className="border-b border-line last:border-0">
              <button onClick={() => setOpenId(i.id)} className="flex w-full flex-wrap items-center justify-between gap-x-6 gap-y-2 px-5 py-4 text-left hover:bg-cream">
                <span className="min-w-0">
                  <span className="flex flex-wrap items-center gap-2 font-body text-[13.5px] font-semibold text-charcoal">
                    {i.contact.name}
                    <StatusChip status={i.status} />
                    {i.repeats && <span className="mc-chip bg-violet-soft text-violet">Repeats</span>}
                    {i.automatic && i.status === 'draft' && <span className="mc-chip bg-gold-soft text-charcoal">Check and send</span>}
                  </span>
                  <span className="mt-1 block font-body text-[12.5px] text-charcoal-soft">
                    {i.number}, {formatDay(i.issueDate)}, {kind === 'estimate' ? 'valid until' : 'due'} {formatDay(i.dueDate)}
                  </span>
                </span>
                <span className="mc-tnum ml-auto text-right font-body text-[14px] font-semibold text-charcoal">
                  {formatMoney(i.total)}
                  {i.paid > 0 && i.balance > 0 && (
                    <span className="block text-[12px] font-normal text-charcoal-soft">{formatMoney(i.balance)} still owed</span>
                  )}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
