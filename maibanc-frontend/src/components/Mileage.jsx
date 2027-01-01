import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import api, { describeError } from '../api';
import { downloadCsv } from '../download';
import { formatDay, formatMoney, localToday } from '../format';
import { useWorkspace } from '../workspace';
import { ErrorNote, Field, LinkButton, PageHeader } from './Form';

const KINDS = { business: 'Business', medical: 'Medical', charity: 'Charity' };
const EMPTY = { date: '', miles: '', kind: 'business', purpose: '', origin: '', destination: '', roundTrip: false };
const centsPerMile = (rate) => `${Number((rate * 100).toFixed(2))}¢`;

const yearsBack = (count = 6) => Array.from({ length: count }, (_, i) => new Date().getFullYear() - i);

function TripForm({ initial, tripId, onDone, onCancel }) {
  const [form, setForm] = useState(initial);
  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }));
  const miles = (parseFloat(form.miles) || 0) * (form.roundTrip ? 2 : 1);
  const save = useMutation({
    mutationFn: async () => {
      const { roundTrip: _, ...fields } = form;
      const body = { ...fields, miles };
      return tripId ? api.patch(`/api/mileage/${tripId}`, body) : api.post('/api/mileage', body);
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
      <ErrorNote>{save.error && describeError(save.error, 'Check the date and the miles.')}</ErrorNote>
      <div className="grid grid-cols-1 items-end gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <Field label="Date">
          <input required type="date" value={form.date} onChange={set('date')} className="mc-input w-full" />
        </Field>
        <Field label="What It Was For">
          <input required maxLength={200} value={form.purpose} onChange={set('purpose')} placeholder="Site visit, Acme" className="mc-input w-full" />
        </Field>
        <Field label="Type">
          <select value={form.kind} onChange={set('kind')} className="mc-select w-full">
            {Object.entries(KINDS).map(([id, label]) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </select>
        </Field>
        <Field label="From">
          <input maxLength={200} value={form.origin} onChange={set('origin')} className="mc-input w-full" />
        </Field>
        <Field label="To">
          <input maxLength={200} value={form.destination} onChange={set('destination')} className="mc-input w-full" />
        </Field>
        <div className="flex items-end gap-4">
          <Field label="Miles" className="flex-1">
            <input required type="number" min="0.1" step="any" value={form.miles} onChange={set('miles')} className="mc-input w-full" />
          </Field>
          <label className="flex items-center gap-2 pb-2.5 font-body text-[12.5px] text-charcoal">
            <input type="checkbox" checked={form.roundTrip} onChange={set('roundTrip')} /> And back
          </label>
        </div>
      </div>
      <div className="mt-4 flex items-center gap-4">
        <button type="submit" disabled={save.isPending} className="mc-btn-primary">
          {save.isPending ? 'Saving…' : form.roundTrip && miles > 0 ? `Save ${Number(miles.toFixed(2))} Miles` : 'Save Trip'}
        </button>
        <LinkButton tone="text-charcoal-soft" onClick={onCancel}>
          Cancel
        </LinkButton>
      </div>
    </form>
  );
}

function Rates({ data, canEdit, refresh }) {
  const [form, setForm] = useState({ kind: 'business', from: `${data.year}-01-01`, cents: '' });
  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value }));
  const act = useMutation({
    mutationFn: async (removeId) =>
      removeId
        ? api.delete(`/api/mileage/rates/${removeId}`)
        : api.put('/api/mileage/rates', { kind: form.kind, from: form.from, rate: parseFloat(form.cents) / 100 }),
    onSuccess: () => {
      setForm((f) => ({ ...f, cents: '' }));
      refresh();
    },
  });
  return (
    <section className="mc-card mt-6 p-6">
      <h2 className="mb-1 font-display text-[15px] font-bold text-charcoal">Rates per Mile in {data.year}</h2>
      {data.irsRates.length > 0 ? (
        <ul className="mb-4 font-body text-[13px] text-charcoal">
          {data.irsRates.map((r) => (
            <li key={r.from} className="mc-tnum">
              IRS standard from {formatDay(r.from)}: business {centsPerMile(r.business)}, medical {centsPerMile(r.medical)}, charity {centsPerMile(r.charity)}
            </li>
          ))}
        </ul>
      ) : (
        <p className="mb-4 font-body text-[13px] text-charcoal-soft">No IRS rate for {data.year} is built in. Enter the one you use.</p>
      )}
      {data.ownRates.map((r) => (
        <p key={r.id} className="mc-tnum mb-2 font-body text-[13px] text-charcoal">
          Yours from {formatDay(r.from)}: {KINDS[r.kind].toLowerCase()} {centsPerMile(r.rate)}
          {canEdit && (
            <LinkButton tone="text-negative" className="ml-3" disabled={act.isPending} onClick={() => act.mutate(r.id)}>
              Remove
            </LinkButton>
          )}
        </p>
      ))}
      <ErrorNote>{act.error && describeError(act.error, 'Enter a rate and a date.')}</ErrorNote>
      {canEdit && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            act.mutate(null);
          }}
          className="flex flex-wrap items-end gap-4 border-t border-line pt-4"
        >
          <Field label="Use My Own Rate For">
            <select value={form.kind} onChange={set('kind')} className="mc-select">
              {Object.entries(KINDS).map(([id, label]) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </select>
          </Field>
          <Field label="From">
            <input required type="date" min={`${data.year}-01-01`} max={`${data.year}-12-31`} value={form.from} onChange={set('from')} className="mc-input" />
          </Field>
          <Field label="Cents per Mile">
            <input required type="number" min="0" max="1000" step="0.01" value={form.cents} onChange={set('cents')} className="mc-input w-28" />
          </Field>
          <button type="submit" disabled={act.isPending} className="mc-btn-secondary">
            Set Rate
          </button>
        </form>
      )}
    </section>
  );
}

export default function Mileage() {
  const { canEdit } = useWorkspace();
  const queryClient = useQueryClient();
  const [year, setYear] = useState(() => new Date().getFullYear());
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState(null);
  const { data, error } = useQuery({
    queryKey: ['mileage', year],
    queryFn: async () => (await api.get(`/api/mileage?year=${year}`)).data,
  });
  const done = () => {
    setAdding(false);
    setEditing(null);
    queryClient.invalidateQueries();
  };
  const [confirming, setConfirming] = useState(null);
  const remove = useMutation({ mutationFn: async (id) => api.delete(`/api/mileage/${id}`), onSuccess: done });

  return (
    <div className="p-8">
      <PageHeader
        title="Mileage"
        actions={
          <>
            <select aria-label="Year" value={year} onChange={(e) => setYear(Number(e.target.value))} className="mc-select">
              {yearsBack().map((y) => (
                <option key={y}>{y}</option>
              ))}
            </select>
            <button disabled={!data?.trips.length} onClick={() => downloadCsv(`/api/mileage/export.csv?year=${year}`, `maibanc-mileage-${year}.csv`)} className="mc-btn-secondary">
              Export CSV
            </button>
            {canEdit && !adding && (
              <button onClick={() => setAdding(true)} className="mc-btn-primary">
                Log a Trip
              </button>
            )}
          </>
        }
      >
        Keep a record of each drive as you make it. Commuting between home and a regular workplace usually doesn't count.
      </PageHeader>
      <ErrorNote>{error && describeError(error, "Couldn't load your mileage.")}</ErrorNote>
      {adding && <TripForm initial={{ ...EMPTY, date: localToday() }} onDone={done} onCancel={() => setAdding(false)} />}
      {data && (
        <>
          <div className="mb-6 grid grid-cols-1 gap-4 sm:grid-cols-3">
            {data.totals.map((t) => (
              <div key={t.kind} className="mc-card p-5">
                <div className="font-body text-[12px] font-semibold uppercase tracking-wide text-charcoal-soft">{KINDS[t.kind]}</div>
                <div className="mc-tnum mt-1 font-display text-xl font-bold text-charcoal">{t.miles.toLocaleString('en-US')} miles</div>
                <div className="mc-tnum font-body text-[12.5px] text-charcoal-soft">
                  {t.missingRate ? 'Set a rate below to see what it comes to' : `${formatMoney(t.amount)} at the rates below`}
                </div>
              </div>
            ))}
          </div>
          <section className="mc-card p-6">
            <h2 className="mb-2 font-display text-[15px] font-bold text-charcoal">Trips in {year}</h2>
            <ErrorNote>{remove.error && describeError(remove.error, 'That did not work.')}</ErrorNote>
            {data.trips.length === 0 && <p className="font-body text-[13px] text-charcoal-soft">None logged.</p>}
            {data.trips.map((t) =>
              editing === t.id ? (
                <TripForm
                  key={t.id}
                  tripId={t.id}
                  initial={{ ...t, miles: String(t.miles), origin: t.origin ?? '', destination: t.destination ?? '', roundTrip: false }}
                  onDone={done}
                  onCancel={() => setEditing(null)}
                />
              ) : (
                <div key={t.id} className="flex flex-wrap items-center justify-between gap-x-6 gap-y-1 border-b border-line py-3 font-body text-[13px] last:border-0">
                  <span className="min-w-0 break-words text-charcoal">
                    {t.purpose}
                    <span className="block text-[12px] text-charcoal-soft">
                      {formatDay(t.date)}, {KINDS[t.kind].toLowerCase()}
                      {t.origin && `, from ${t.origin}`}
                      {t.destination && ` to ${t.destination}`}
                    </span>
                  </span>
                  <span className="ml-auto flex items-center gap-4">
                    <span className="mc-tnum font-semibold text-charcoal">{t.miles} mi</span>
                    {canEdit && (
                      <>
                        <LinkButton onClick={() => setEditing(t.id)}>Edit</LinkButton>
                        <LinkButton
                          tone="text-negative"
                          disabled={remove.isPending}
                          onClick={() => (confirming === t.id ? remove.mutate(t.id) : setConfirming(t.id))}
                          onBlur={() => setConfirming(null)}
                        >
                          {confirming === t.id ? 'Delete This Trip?' : 'Delete'}
                        </LinkButton>
                      </>
                    )}
                  </span>
                </div>
              )
            )}
          </section>
          <Rates key={year} data={data} canEdit={canEdit} refresh={() => queryClient.invalidateQueries()} />
        </>
      )}
    </div>
  );
}
