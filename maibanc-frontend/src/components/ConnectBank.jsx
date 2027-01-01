import { usePlaidLink } from 'react-plaid-link';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import api, { describeError } from '../api';
import { useStamp } from '../useStamp';
import { useWorkspace } from '../workspace';
import ImportPanel from './ImportPanel';
import { AddManualAccount, ManualAccountActions } from './ManualAccount';

function EditableAccountName({ account, onSave, disabled }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(account.nickname ?? '');

  if (disabled) return <span className="font-body text-[13px] text-charcoal">{account.nickname ?? account.name}</span>;

  if (!editing) {
    return (
      <button
        onClick={() => {
          setValue(account.nickname ?? '');
          setEditing(true);
        }}
        className="group flex items-center gap-1.5 text-left font-body text-[13px] text-charcoal"
      >
        {account.nickname ?? account.name}
        <span className="text-[11px] text-charcoal-soft opacity-0 group-hover:opacity-100">Rename</span>
      </button>
    );
  }

  const commit = () => {
    setEditing(false);
    const trimmed = value.trim();
    if (trimmed !== (account.nickname ?? '')) onSave(trimmed || null);
  };

  return (
    <input
      autoFocus
      value={value}
      onChange={(e) => setValue(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur();
        if (e.key === 'Escape') {
          setValue(account.nickname ?? '');
          setEditing(false);
        }
      }}
      placeholder={account.name}
      className="mc-input py-1 text-[13px]"
    />
  );
}

// Keyed by Plaid's ITEM webhook error_code — set on the item only when the
// ITEM/ERROR webhook fires. "expiring" is a separate status (from the
// PENDING_EXPIRATION webhook, which carries no error_code) and is handled
// via reconnectMessage below instead of this map.
const ERROR_MESSAGES = {
  ITEM_LOGIN_REQUIRED: 'This bank needs you to log in again — your credentials or MFA likely changed.',
};

// "manual" is the placeholder item manually-imported accounts hang off of
// (see backend routes/imports.ts) — it has no real Plaid connection to
// reconnect, so it should never show the "needs attention" treatment.
function needsReconnect(item) {
  return !['active', 'manual', 'disconnected'].includes(item.status);
}

function reconnectMessage(item) {
  if (item.status === 'expiring') {
    return 'This connection is about to expire and will need to be refreshed soon.';
  }
  return ERROR_MESSAGES[item.errorCode] ?? 'This connection needs attention — click Reconnect to fix it.';
}

function ReconnectButton({ itemId, onReconnected }) {
  const [updateToken, setUpdateToken] = useState(null);

  const fetchUpdateToken = useMutation({
    mutationFn: async () => (await api.post('/api/plaid/link-token/update', { itemId })).data.linkToken,
    onSuccess: (token) => setUpdateToken(token),
  });

  const { open, ready } = usePlaidLink({
    token: updateToken,
    onSuccess: async () => {
      await api.post(`/api/plaid/items/${itemId}/reconnected`);
      onReconnected();
    },
  });

  useEffect(() => {
    if (updateToken && ready) open();
  }, [updateToken, ready, open]);

  return (
    <button
      onClick={() => fetchUpdateToken.mutate()}
      disabled={fetchUpdateToken.isPending}
      className="mc-btn-secondary text-[12px]"
    >
      {fetchUpdateToken.isPending ? 'Preparing…' : 'Reconnect'}
    </button>
  );
}

// Asks before removing anything. Keeping history is the safe default; a bank
// that's already unlinked (or was only ever file imports) can only be deleted.
function RemoveBank({ item, mutation }) {
  const [asking, setAsking] = useState(false);
  const linked = item.status !== 'manual' && item.status !== 'disconnected';
  const remove = (history) =>
    mutation.mutate({ itemId: item.id, history }, { onSuccess: () => setAsking(false) });

  if (!asking) {
    return (
      <button
        onClick={() => setAsking(true)}
        className="font-body text-[12px] font-semibold text-negative hover:underline"
      >
        {linked ? 'Disconnect' : 'Delete history'}
      </button>
    );
  }

  return (
    <div role="group" aria-label={`Remove ${item.institutionName}`} className="max-w-sm text-right font-body text-[12px] text-charcoal">
      <p className="mb-2">
        {linked
          ? 'Keep the transactions already downloaded? If you keep them, they stay in your reports.'
          : 'Permanently delete these accounts and all their transactions? This cannot be undone.'}
      </p>
      <div className="flex flex-wrap justify-end gap-3">
        {linked && (
          <button onClick={() => remove('keep')} disabled={mutation.isPending} className="mc-btn-secondary text-[12px]">
            Disconnect, keep history
          </button>
        )}
        <button
          onClick={() => remove('delete')}
          disabled={mutation.isPending}
          className="font-semibold text-negative hover:underline disabled:opacity-50"
        >
          {linked ? 'Disconnect and delete history' : 'Delete permanently'}
        </button>
        <button onClick={() => setAsking(false)} className="text-charcoal-soft hover:underline">
          Cancel
        </button>
      </div>
      {mutation.isError && <p className="mt-2 text-negative">{describeError(mutation.error, 'That did not work.')}</p>}
    </div>
  );
}

// Personal and business accounts are often under one bank login, so each account can be put where it belongs.
function MoveAccount({ account, onMoved }) {
  const { workspaces, current } = useWorkspace();
  const targets = workspaces.filter((w) => w.id !== current.id && w.role !== 'viewer');
  const [target, setTarget] = useState(null);
  const move = useMutation({
    mutationFn: async () => api.patch(`/api/accounts/${account.id}/workspace`, { workspaceId: target.id }),
    onSuccess: () => onMoved(target.name),
  });
  if (targets.length === 0) return null;

  if (!target) {
    return (
      <select
        value=""
        onChange={(e) => setTarget(targets.find((w) => w.id === e.target.value) ?? null)}
        aria-label={`Move ${account.nickname ?? account.name} to another workspace`}
        className="mc-select mt-1 block py-0.5 text-[11.5px]"
      >
        <option value="">Move to…</option>
        {targets.map((w) => (
          <option key={w.id} value={w.id}>
            {w.name}
          </option>
        ))}
      </select>
    );
  }
  return (
    <div className="mt-1 max-w-sm font-body text-[12px] text-charcoal">
      <p className="mb-1.5">
        Move this account and its transactions to {target.name}? It keeps updating. Bills and savings goals here stop being linked to it.
      </p>
      <div className="flex gap-3">
        <button onClick={() => move.mutate()} disabled={move.isPending} className="font-semibold text-green hover:underline">
          {move.isPending ? 'Moving…' : 'Move'}
        </button>
        <button onClick={() => setTarget(null)} className="text-charcoal-soft hover:underline">
          Cancel
        </button>
      </div>
      {move.isError && <p className="mt-1 text-negative">{describeError(move.error, 'That did not work.')}</p>}
    </div>
  );
}

// Plaid's OAuth institutions (Fidelity, many large brokerages) navigate the
// whole tab away to the bank's real login page, then back to our
// PLAID_REDIRECT_URI with ?oauth_state_id=... appended. Resuming that flow
// requires the SAME link token used to start it (a fresh one won't work),
// so it's persisted across the navigation in sessionStorage.
const LINK_TOKEN_KEY = 'maibanc_plaid_link_token';

export default function ConnectBank() {
  const queryClient = useQueryClient();
  const { current, canEdit, isOwner } = useWorkspace();
  const [stamp, showStamp] = useStamp();
  const isOAuthReturn = window.location.search.includes('oauth_state_id');
  const [linkToken, setLinkToken] = useState(() =>
    isOAuthReturn ? sessionStorage.getItem(LINK_TOKEN_KEY) : null
  );

  const { data: fetchedToken, error: linkTokenError } = useQuery({
    queryKey: ['linkToken'],
    queryFn: async () => (await api.post('/api/plaid/link-token')).data.linkToken,
    enabled: isOwner && !isOAuthReturn,
  });

  useEffect(() => {
    if (fetchedToken) {
      sessionStorage.setItem(LINK_TOKEN_KEY, fetchedToken);
      setLinkToken(fetchedToken);
    }
  }, [fetchedToken]);

  const { data: items, isLoading, error: itemsError } = useQuery({
    queryKey: ['plaidItems'],
    queryFn: async () => (await api.get('/api/plaid/items')).data?.items || [],
  });

  const { data: accountsData } = useQuery({
    queryKey: ['accounts'],
    queryFn: async () => (await api.get('/api/accounts')).data,
  });

  const exchangeToken = useMutation({
    mutationFn: async (publicToken) => api.post('/api/plaid/exchange-public-token', { publicToken }),
    onSuccess: () => {
      sessionStorage.removeItem(LINK_TOKEN_KEY);
      queryClient.invalidateQueries({ queryKey: ['plaidItems'] });
      queryClient.invalidateQueries({ queryKey: ['accounts'] });
      queryClient.invalidateQueries({ queryKey: ['transactions'] });
      showStamp('Connected');
    },
  });

  const deleteItem = useMutation({
    mutationFn: async ({ itemId, history }) => api.delete(`/api/plaid/items/${itemId}`, { params: { history } }),
    onSuccess: (_res, { history }) => {
      // Balances, budgets, reports and net worth can all change.
      queryClient.invalidateQueries();
      showStamp(history === 'delete' ? 'Deleted' : 'Disconnected');
    },
  });

  const businessToggle = useMutation({
    mutationFn: async ({ id, isBusiness }) => api.patch(`/api/accounts/${id}/business`, { isBusiness }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['plaidItems'] }),
  });

  const renameAccount = useMutation({
    mutationFn: async ({ id, nickname }) => api.patch(`/api/accounts/${id}/nickname`, { nickname }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['plaidItems'] });
      queryClient.invalidateQueries({ queryKey: ['accounts'] });
      showStamp('Renamed');
    },
  });

  const { open, ready } = usePlaidLink({
    token: linkToken,
    onSuccess: (publicToken) => exchangeToken.mutate(publicToken),
    receivedRedirectUri: isOAuthReturn ? window.location.href : undefined,
  });

  // Auto-resume: Plaid Link reopens itself once `ready` with the OAuth
  // return context, no click needed. Clean the ?oauth_state_id= param
  // afterward so a refresh doesn't try to resume a spent flow.
  useEffect(() => {
    if (isOAuthReturn && ready) {
      open();
      window.history.replaceState(null, '', window.location.pathname);
    }
  }, [isOAuthReturn, ready, open]);

  return (
    <div className="p-10">
      <div className="mb-2 flex items-center gap-3">
        <h1 className="font-display text-2xl font-bold text-charcoal">Connect Bank</h1>
        {stamp && <span className="mc-chip bg-green-soft text-green">{stamp}</span>}
      </div>
      <p className="mb-6 max-w-md font-body text-[13.5px] text-charcoal-soft">
        {isOwner
          ? 'Link a bank, credit card, brokerage, retirement, or business account via Plaid.'
          : 'Only an owner of this workspace can connect or disconnect banks.'}
      </p>

      {isOAuthReturn && !linkToken && (
        <div className="mb-6 max-w-md rounded-xl border border-negative/30 bg-coral-soft p-4 font-body text-[13px] text-negative">
          Lost track of that connection after returning from your bank's login page (the browser
          session storage was cleared). Please click "Link an Account" and try again.
        </div>
      )}

      {isOwner && (
        <button onClick={() => open()} disabled={!ready || exchangeToken.isPending} className="mc-btn-primary mb-10">
          {exchangeToken.isPending ? 'Connecting…' : 'Link an Account'}
        </button>
      )}

      {linkTokenError && (
        <div className="-mt-6 mb-10 max-w-md rounded-xl border border-negative/30 bg-coral-soft p-4 font-body text-[13px] text-negative">
          {describeError(linkTokenError, 'Bank linking is unavailable right now.')}
        </div>
      )}

      <h2 className="mb-3 font-body text-[11.5px] font-semibold uppercase tracking-wide text-charcoal-soft">
        Connected Institutions
      </h2>
      {isLoading ? (
        <p className="font-body text-[13px] text-charcoal-soft">Loading…</p>
      ) : itemsError ? (
        <p className="mb-10 font-body text-[13px] text-negative">Couldn't load your connected accounts.</p>
      ) : items?.length > 0 ? (
        <div className="mb-10 space-y-4">
          {items.map((item) => (
            <div key={item.id} className="mc-card p-5">
              <div className="mb-3 flex items-center justify-between">
                <div className="font-display text-[15px] font-bold text-charcoal">
                  {item.institutionName}
                  {item.status === 'disconnected' && (
                    <span className="ml-2 font-body text-[12px] font-normal text-charcoal-soft">Disconnected, history kept</span>
                  )}
                  {!item.managedHere && (
                    <span className="ml-2 font-body text-[12px] font-normal text-charcoal-soft">Linked in another workspace</span>
                  )}
                </div>
                <div className="flex items-center gap-4">
                  {isOwner && item.managedHere && needsReconnect(item) && (
                    <ReconnectButton
                      itemId={item.id}
                      onReconnected={() => {
                        queryClient.invalidateQueries({ queryKey: ['plaidItems'] });
                        showStamp('Reconnected');
                      }}
                    />
                  )}
                  {isOwner && item.managedHere && <RemoveBank item={item} mutation={deleteItem} />}
                </div>
              </div>
              {needsReconnect(item) && (
                <div className="mb-3 rounded-lg border border-gold/30 bg-gold-soft p-3 font-body text-[12.5px] text-charcoal">
                  {item.managedHere ? reconnectMessage(item) : 'This bank needs attention in the workspace where it was linked.'}
                </div>
              )}
              <table className="mc-table w-full">
                <thead>
                  <tr>
                    <th>Account</th>
                    <th>Balance</th>
                    <th className="text-right">Business</th>
                  </tr>
                </thead>
                <tbody>
                  {item.accounts.map((a) => (
                    <tr key={a.id}>
                      <td>
                        <EditableAccountName
                          account={a}
                          disabled={!canEdit}
                          onSave={(nickname) => renameAccount.mutate({ id: a.id, nickname })}
                        />
                        {item.status === 'manual' && <ManualAccountActions account={a} />}
                        {isOwner && (
                          <MoveAccount
                            account={a}
                            onMoved={(name) => {
                              queryClient.invalidateQueries();
                              showStamp(`Moved to ${name}`);
                            }}
                          />
                        )}
                      </td>
                      <td className="mc-tnum font-body text-[13px] text-charcoal-soft">
                        {a.currentBalance == null
                          ? '—'
                          : `$${a.currentBalance.toLocaleString('en-US', { maximumFractionDigits: 2 })}`}
                      </td>
                      <td className="text-right">
                        <button
                          className="mc-toggle"
                          data-on={String(!!a.isBusiness)}
                          onClick={() => businessToggle.mutate({ id: a.id, isBusiness: !a.isBusiness })}
                          disabled={!canEdit || current.kind === 'business'}
                          aria-label={`Mark ${a.name} as business account`}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ))}
        </div>
      ) : (
        <p className="mb-10 font-body text-[13px] text-charcoal-soft">No accounts connected yet.</p>
      )}

      {canEdit && <AddManualAccount onAdded={() => showStamp('Added')} />}
      {canEdit && <ImportPanel accounts={(accountsData?.accounts ?? []).filter((a) => a.type !== 'asset')} />}
    </div>
  );
}
