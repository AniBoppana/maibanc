import { useMutation, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import api, { describeError } from '../api';
import { clearPendingInvite, pendingInvite, ROLE_LABELS, useWorkspace } from '../workspace';

/** Shown after someone opens an invitation link and signs in. */
export default function InviteBanner() {
  const { switchTo } = useWorkspace();
  const [token, setToken] = useState(pendingInvite);

  const { data: invitation, error } = useQuery({
    queryKey: ['invitation', token],
    queryFn: async () => (await api.post('/api/invitations/lookup', { token })).data.invitation,
    enabled: Boolean(token),
    retry: false,
  });
  const accept = useMutation({
    mutationFn: async () => (await api.post('/api/invitations/accept', { token })).data,
    onSuccess: ({ workspaceId }) => {
      dismiss();
      switchTo(workspaceId);
    },
  });
  const dismiss = () => {
    clearPendingInvite();
    setToken(null);
  };

  if (!token || (!invitation && !error)) return null;
  const problem = error ?? accept.error;
  return (
    <div className="mx-10 mt-8 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-blue/30 bg-blue-soft p-4 font-body text-[13px] text-charcoal">
      <span>
        {problem ? (
          describeError(problem, 'This invitation could not be opened.')
        ) : (
          <>
            You've been invited to <strong>{invitation.workspaceName}</strong> as {ROLE_LABELS[invitation.role]}.
          </>
        )}
      </span>
      <span className="flex gap-3">
        {!problem && (
          <button onClick={() => accept.mutate()} disabled={accept.isPending} className="mc-btn-primary py-1.5 text-[12.5px]">
            {accept.isPending ? 'Joining…' : 'Accept'}
          </button>
        )}
        <button onClick={dismiss} className="mc-btn-secondary py-1.5 text-[12.5px]">
          {problem ? 'Close' : 'Not now'}
        </button>
      </span>
    </div>
  );
}
