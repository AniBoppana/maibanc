import { createContext, useContext } from 'react';

const STORAGE_KEY = 'maibanc:workspace';

// The workspace every request is about (api.js sends it along). Kept per tab, so
// two tabs can show two businesses; a new tab opens the one used last.
let workspaceId = (() => {
  try {
    return sessionStorage.getItem(STORAGE_KEY) ?? localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
})();

export const getWorkspaceId = () => workspaceId;

export function setWorkspaceId(id) {
  workspaceId = id;
  try {
    for (const storage of [sessionStorage, localStorage]) {
      if (id) storage.setItem(STORAGE_KEY, id);
      else storage.removeItem(STORAGE_KEY);
    }
  } catch {
    // The choice just won't survive a reload in this browser.
  }
}

export const ROLE_LABELS = { owner: 'Owner', bookkeeper: 'Bookkeeper', viewer: 'View only' };

export const WorkspaceContext = createContext({
  workspaces: [],
  current: null,
  canEdit: false, // owners and bookkeepers
  isOwner: false,
  switchTo: (_id) => {},
});

/** The server enforces roles; these only decide which controls are worth showing. */
export const useWorkspace = () => useContext(WorkspaceContext);

// An invitation link is <app>/#invite=<token>. Signing in can navigate away and
// back, so the token is set aside as soon as the app loads.
const INVITE_KEY = 'maibanc:invite';
const invited = /^#invite=([\w-]+)$/.exec(window.location.hash)?.[1];
if (invited) {
  sessionStorage.setItem(INVITE_KEY, invited);
  window.history.replaceState(null, '', window.location.pathname);
}

export const inviteLink = (token) => `${window.location.origin}${window.location.pathname}#invite=${token}`;
export const pendingInvite = () => sessionStorage.getItem(INVITE_KEY);
export const clearPendingInvite = () => sessionStorage.removeItem(INVITE_KEY);
