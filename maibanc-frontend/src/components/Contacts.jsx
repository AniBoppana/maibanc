import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import api, { describeError } from '../api';
import { useWorkspace } from '../workspace';
import { ErrorNote, Field, LinkButton, PageHeader, Tabs } from './Form';

const EMPTY = { name: '', isClient: true, isVendor: false, email: '', phone: '', address: '', notes: '' };
const roles = (c) => [c.isClient && 'Client', c.isVendor && 'Vendor'].filter(Boolean).join(' & ');

export function ContactForm({ initial = EMPTY, contactId, onDone, onCancel }) {
  const [form, setForm] = useState(() => Object.fromEntries(Object.keys(EMPTY).map((k) => [k, initial[k] ?? ''])));
  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }));
  const save = useMutation({
    mutationFn: async () => (contactId ? api.patch(`/api/contacts/${contactId}`, form) : api.post('/api/contacts', form)).then((r) => r.data.contact),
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
      <ErrorNote>{save.error && describeError(save.error, 'Enter a name.')}</ErrorNote>
      <div className="grid grid-cols-1 items-start gap-4 sm:grid-cols-2">
        <Field label="Name">
          <input autoFocus required maxLength={120} value={form.name} onChange={set('name')} className="mc-input w-full" />
        </Field>
        <fieldset>
          <legend className="mb-1.5 font-body text-[11.5px] font-semibold uppercase tracking-wide text-charcoal-soft">This Is</legend>
          <div className="flex gap-5 py-2.5 font-body text-[13px] text-charcoal">
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={form.isClient} onChange={set('isClient')} /> A client
            </label>
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={form.isVendor} onChange={set('isVendor')} /> A vendor
            </label>
          </div>
        </fieldset>
        <Field label="Email">
          <input type="email" value={form.email} onChange={set('email')} className="mc-input w-full" />
        </Field>
        <Field label="Phone">
          <input maxLength={60} value={form.phone} onChange={set('phone')} className="mc-input w-full" />
        </Field>
        <Field label="Address">
          <textarea rows={3} maxLength={500} value={form.address} onChange={set('address')} className="mc-input w-full" />
        </Field>
        <Field label="Notes (Only Seen Here)">
          <textarea rows={3} maxLength={2000} value={form.notes} onChange={set('notes')} className="mc-input w-full" />
        </Field>
      </div>
      <div className="mt-4 flex items-center gap-4">
        <button type="submit" disabled={save.isPending || (!form.isClient && !form.isVendor)} className="mc-btn-primary">
          {save.isPending ? 'Saving…' : 'Save'}
        </button>
        <LinkButton tone="text-charcoal-soft" onClick={onCancel}>
          Cancel
        </LinkButton>
      </div>
    </form>
  );
}

function ContactCard({ contact, canEdit, refresh }) {
  const [mode, setMode] = useState(null); // 'edit' | 'delete'
  const act = useMutation({
    mutationFn: async (action) =>
      action === 'delete' ? api.delete(`/api/contacts/${contact.id}`) : api.patch(`/api/contacts/${contact.id}`, { archived: !contact.archived }),
    onSettled: () => {
      setMode(null);
      refresh();
    },
  });
  if (mode === 'edit') {
    const done = () => {
      setMode(null);
      refresh();
    };
    return <ContactForm initial={contact} contactId={contact.id} onDone={done} onCancel={() => setMode(null)} />;
  }
  return (
    <div className="mc-card mb-3 p-5">
      <div className="flex flex-wrap items-center gap-2 font-display text-[15px] font-bold text-charcoal">
        <span className="break-words">{contact.name}</span>
        <span className="mc-chip bg-blue-soft font-body text-blue">{roles(contact)}</span>
        {contact.archived && <span className="mc-chip bg-cream font-body text-charcoal-soft">Archived</span>}
      </div>
      <div className="mt-1 space-y-0.5 break-words font-body text-[12.5px] text-charcoal-soft">
        {(contact.email || contact.phone) && <div>{[contact.email, contact.phone].filter(Boolean).join(', ')}</div>}
        {contact.address && <div className="whitespace-pre-line">{contact.address}</div>}
        {contact.notes && <div className="whitespace-pre-line pt-1 text-charcoal">{contact.notes}</div>}
      </div>
      {act.error && <ErrorNote>{describeError(act.error, 'That did not work.')}</ErrorNote>}
      {canEdit && (
        <div className="mt-3 flex flex-wrap gap-4">
          <LinkButton onClick={() => setMode('edit')}>Edit</LinkButton>
          <LinkButton onClick={() => act.mutate('archive')} disabled={act.isPending}>
            {contact.archived ? 'Restore' : 'Archive'}
          </LinkButton>
          <LinkButton tone="text-negative" onClick={() => (mode === 'delete' ? act.mutate('delete') : setMode('delete'))} disabled={act.isPending}>
            {mode === 'delete' ? 'Delete for good?' : 'Delete'}
          </LinkButton>
        </div>
      )}
    </div>
  );
}

const SHOWN = {
  clients: (c) => c.isClient && !c.archived,
  vendors: (c) => c.isVendor && !c.archived,
  archived: (c) => c.archived,
};

export default function Contacts() {
  const { canEdit } = useWorkspace();
  const queryClient = useQueryClient();
  const [adding, setAdding] = useState(false);
  const [view, setView] = useState('clients');
  const { data, isLoading, error } = useQuery({
    queryKey: ['contacts'],
    queryFn: async () => (await api.get('/api/contacts')).data.contacts,
  });
  const refresh = () => queryClient.invalidateQueries();
  const shown = (data ?? []).filter(SHOWN[view]);

  return (
    <div className="p-10">
      <PageHeader
        title="Clients & Vendors"
        actions={
          canEdit && !adding && (
            <button onClick={() => setAdding(true)} className="mc-btn-primary">
              Add {view === 'vendors' ? 'Vendor' : 'Client'}
            </button>
          )
        }
      >
        The people and companies you bill, and the ones who bill you.
      </PageHeader>
      <Tabs tabs={[['clients', 'Clients'], ['vendors', 'Vendors'], ['archived', 'Archived']]} value={view} onChange={setView} />
      {adding && (
        <ContactForm
          initial={{ ...EMPTY, isClient: view !== 'vendors', isVendor: view === 'vendors' }}
          onDone={() => {
            setAdding(false);
            refresh();
          }}
          onCancel={() => setAdding(false)}
        />
      )}
      {isLoading ? (
        <p className="font-body text-[13px] text-charcoal-soft">Loading…</p>
      ) : error ? (
        <ErrorNote>{describeError(error, "Couldn't load your contacts.")}</ErrorNote>
      ) : shown.length > 0 ? (
        shown.map((c) => <ContactCard key={c.id} contact={c} canEdit={canEdit} refresh={refresh} />)
      ) : (
        <p className="font-body text-[13px] text-charcoal-soft">Nobody here yet.</p>
      )}
    </div>
  );
}
