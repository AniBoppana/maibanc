import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import api, { describeError } from '../api';
import { useStamp } from '../useStamp';
import { inviteLink, ROLE_LABELS, useWorkspace } from '../workspace';
import { ErrorNote, Field } from './Form';

const ROLE_HELP = {
  owner: 'Everything, including people and bank connections',
  bookkeeper: 'Adds and edits records',
  viewer: 'Looks, but cannot change anything',
};

function RoleSelect({ value, onChange, ...props }) {
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)} className="mc-select w-full" {...props}>
      {Object.entries(ROLE_LABELS).map(([role, label]) => (
        <option key={role} value={role}>
          {label}
        </option>
      ))}
    </select>
  );
}

function AddBusiness() {
  const { switchTo } = useWorkspace();
  const [name, setName] = useState('');
  const create = useMutation({
    mutationFn: async () => (await api.post('/api/workspaces', { name })).data.workspace,
    onSuccess: (workspace) => switchTo(workspace.id),
  });
  return (
    <div className="mc-card mb-6 p-6">
      <h2 className="mb-1 font-display text-[15px] font-bold text-charcoal">Add a Business</h2>
      <p className="mb-4 font-body text-[12.5px] text-charcoal-soft">
        Each business keeps its own accounts, budgets and reports, separate from your personal finances.
      </p>
      <ErrorNote>{create.error && describeError(create.error, 'Enter a name of up to 80 characters.')}</ErrorNote>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim()) create.mutate();
        }}
        className="flex flex-wrap items-end gap-4"
      >
        <Field label="Business Name">
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} className="mc-input w-64" />
        </Field>
        <button type="submit" disabled={create.isPending || !name.trim()} className="mc-btn-primary">
          {create.isPending ? 'Adding…' : 'Add Business'}
        </button>
      </form>
    </div>
  );
}

function RenameBusiness({ current, onRenamed }) {
  const [name, setName] = useState(current.name);
  const rename = useMutation({
    mutationFn: async () => api.patch('/api/workspace', { name }),
    onSuccess: onRenamed,
  });
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        rename.mutate();
      }}
      className="mc-card mb-6 flex flex-wrap items-end gap-4 p-6"
    >
      <Field label="Name of This Business">
        <input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} className="mc-input w-64" />
      </Field>
      <button type="submit" disabled={rename.isPending || !name.trim() || name.trim() === current.name} className="mc-btn-secondary">
        Rename
      </button>
    </form>
  );
}

// The business pages are out of the way for people who don't need them, in any kind of workspace.
function BusinessTools({ current }) {
  const queryClient = useQueryClient();
  const toggle = useMutation({
    mutationFn: async () => api.patch('/api/workspace/business-tools', { enabled: !current.businessTools }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['workspaces'] });
      queryClient.invalidateQueries({ queryKey: ['audit-log'] });
    },
  });
  return (
    <div className="mc-card mb-6 p-6">
      <div className="flex items-center justify-between gap-4">
        <h2 className="font-display text-[15px] font-bold text-charcoal">Business Tools</h2>
        <button
          className="mc-toggle"
          data-on={String(current.businessTools)}
          role="switch"
          aria-checked={current.businessTools}
          aria-label="Business tools"
          onClick={() => toggle.mutate()}
          disabled={toggle.isPending}
        />
      </div>
      <p className="mt-1 max-w-lg font-body text-[12.5px] text-charcoal-soft">
        Adds clients, invoices, money owed, mileage, statements and Schedule C to the menu for everyone in {current.name}. Turning this off
        hides them and keeps their records.
      </p>
      {toggle.error && <p className="mt-2 font-body text-[12.5px] text-negative">{describeError(toggle.error, 'That did not work.')}</p>}
    </div>
  );
}

function People({ showStamp }) {
  const queryClient = useQueryClient();
  const [email, setEmail] = useState('');
  const [role, setRole] = useState('bookkeeper');
  const [link, setLink] = useState(null);
  const [removingId, setRemovingId] = useState(null);

  const { data, isLoading } = useQuery({
    queryKey: ['members'],
    queryFn: async () => (await api.get('/api/workspace/members')).data,
  });
  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ['members'] });
    queryClient.invalidateQueries({ queryKey: ['workspaces'] });
    queryClient.invalidateQueries({ queryKey: ['audit-log'] });
  };
  const invite = useMutation({
    mutationFn: async () => (await api.post('/api/workspace/invitations', { email, role })).data,
    onSuccess: ({ invitation, token }) => {
      setLink({ email: invitation.email, href: inviteLink(token) });
      setEmail('');
      refresh();
    },
  });
  const withdraw = useMutation({
    mutationFn: async (id) => api.delete(`/api/workspace/invitations/${id}`),
    onSuccess: () => {
      setLink(null);
      refresh();
    },
  });
  const changeRole = useMutation({
    mutationFn: async ({ id, role: next }) => api.patch(`/api/workspace/members/${id}`, { role: next }),
    onSettled: refresh,
  });
  const remove = useMutation({
    mutationFn: async (id) => api.delete(`/api/workspace/members/${id}`),
    onSettled: () => {
      setRemovingId(null);
      refresh();
    },
  });
  const problem = invite.error ?? withdraw.error ?? changeRole.error ?? remove.error;

  return (
    <div className="mc-card mb-6 p-6">
      <h2 className="mb-4 font-display text-[15px] font-bold text-charcoal">People</h2>
      <ErrorNote>{problem && describeError(problem, 'That did not work.')}</ErrorNote>

      {isLoading ? (
        <p className="font-body text-[13px] text-charcoal-soft">Loading…</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="mc-table" style={{ minWidth: '520px' }}>
            <thead>
              <tr>
                <th>Email</th>
                <th style={{ width: '32%' }}>Role</th>
                <th style={{ width: '28%' }}></th>
              </tr>
            </thead>
            <tbody>
              {data?.members.map((m) => (
                <tr key={m.id}>
                  <td className="break-words text-charcoal">
                    {m.email ?? 'No email on file'}
                    {m.isYou && <span className="text-charcoal-soft"> (you)</span>}
                  </td>
                  <td>
                    {m.isPermanent ? (
                      ROLE_LABELS[m.role]
                    ) : (
                      <RoleSelect
                        value={m.role}
                        onChange={(next) => changeRole.mutate({ id: m.id, role: next })}
                        aria-label={`Role of ${m.email}`}
                      />
                    )}
                  </td>
                  <td className="text-right text-[12px]">
                    {!m.isPermanent &&
                      (removingId === m.id ? (
                        <span className="space-x-3">
                          <button onClick={() => remove.mutate(m.id)} disabled={remove.isPending} className="font-semibold text-negative hover:underline">
                            Remove access
                          </button>
                          <button onClick={() => setRemovingId(null)} className="text-charcoal-soft hover:underline">
                            Cancel
                          </button>
                        </span>
                      ) : (
                        <button onClick={() => setRemovingId(m.id)} className="font-semibold text-negative hover:underline">
                          Remove
                        </button>
                      ))}
                  </td>
                </tr>
              ))}
              {data?.invitations.map((i) => (
                <tr key={i.id}>
                  <td className="break-words text-charcoal-soft">{i.email}</td>
                  <td className="text-charcoal-soft">
                    {ROLE_LABELS[i.role]}, invited until {new Date(i.expiresAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}
                  </td>
                  <td className="text-right text-[12px]">
                    <button onClick={() => withdraw.mutate(i.id)} disabled={withdraw.isPending} className="font-semibold text-negative hover:underline">
                      Withdraw
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <form
        onSubmit={(e) => {
          e.preventDefault();
          invite.mutate();
        }}
        className="mt-6 flex flex-wrap items-end gap-4 border-t border-line pt-5"
      >
        <Field label="Invite by Email">
          <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} className="mc-input w-64" />
        </Field>
        <Field label="Role">
          <RoleSelect value={role} onChange={setRole} />
        </Field>
        <button type="submit" disabled={invite.isPending} className="mc-btn-primary">
          {invite.isPending ? 'Creating…' : 'Create Invitation'}
        </button>
        <p className="w-full font-body text-[12px] text-charcoal-soft">{ROLE_LABELS[role]}: {ROLE_HELP[role]}.</p>
      </form>

      {link && (
        <div className="mt-4 rounded-xl border border-green/30 bg-green-soft p-4 font-body text-[12.5px] text-charcoal">
          <p className="mb-2">
            Send this link to <strong>{link.email}</strong>. It works once, for 14 days, and only when they sign in with that
            address. It won't be shown again.
          </p>
          <div className="flex gap-2">
            <input readOnly value={link.href} onFocus={(e) => e.target.select()} className="mc-input w-full text-[12px]" aria-label="Invitation link" />
            <button
              type="button"
              onClick={async () => {
                await navigator.clipboard.writeText(link.href);
                showStamp('Copied');
              }}
              className="mc-btn-secondary shrink-0"
            >
              Copy
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function AuditLog() {
  const { data, isLoading, hasNextPage, fetchNextPage, isFetchingNextPage } = useInfiniteQuery({
    queryKey: ['audit-log'],
    queryFn: async ({ pageParam }) => (await api.get('/api/workspace/audit-log', { params: { after: pageParam } })).data,
    initialPageParam: undefined,
    getNextPageParam: (page) => (page.hasMore ? page.entries[page.entries.length - 1].id : undefined),
    staleTime: 0,
  });
  const entries = data?.pages.flatMap((p) => p.entries) ?? [];

  return (
    <div className="mc-card p-6">
      <h2 className="mb-4 font-display text-[15px] font-bold text-charcoal">Change History</h2>
      {isLoading ? (
        <p className="font-body text-[13px] text-charcoal-soft">Loading…</p>
      ) : entries.length === 0 ? (
        <p className="font-body text-[13px] text-charcoal-soft">Changes made from now on will be listed here.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="mc-table mc-table-compact" style={{ minWidth: '560px' }}>
            <thead>
              <tr>
                <th style={{ width: '20%' }}>When</th>
                <th style={{ width: '26%' }}>Who</th>
                <th>What</th>
              </tr>
            </thead>
            <tbody>
              {entries.map((e) => (
                <tr key={e.id}>
                  <td className="text-charcoal-soft">
                    {new Date(e.at).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })}
                  </td>
                  <td className="break-words text-charcoal-soft">{e.who}</td>
                  <td className="break-words text-charcoal">{e.summary}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {hasNextPage && (
        <button onClick={() => fetchNextPage()} disabled={isFetchingNextPage} className="mc-btn-secondary mt-4">
          {isFetchingNextPage ? 'Loading…' : 'Show older changes'}
        </button>
      )}
    </div>
  );
}

export default function Workspace() {
  const queryClient = useQueryClient();
  const { current, isOwner } = useWorkspace();
  const [stamp, showStamp] = useStamp();

  return (
    <div className="p-10">
      <div className="mb-1 flex items-center gap-3">
        <h1 className="font-display text-2xl font-bold text-charcoal">Workspace</h1>
        {stamp && <span className="mc-chip bg-green-soft text-green">{stamp}</span>}
      </div>
      <p className="mb-6 font-body text-[13.5px] text-charcoal-soft">
        {current?.name}. Your role: {ROLE_LABELS[current?.role]}.
      </p>
      {isOwner && current.kind === 'business' && (
        <RenameBusiness
          key={current.id}
          current={current}
          onRenamed={() => {
            queryClient.invalidateQueries({ queryKey: ['workspaces'] });
            queryClient.invalidateQueries({ queryKey: ['audit-log'] });
            showStamp('Renamed');
          }}
        />
      )}
      {isOwner && <BusinessTools current={current} />}
      {isOwner && <People showStamp={showStamp} />}
      <AddBusiness />
      {isOwner && <AuditLog />}
    </div>
  );
}
