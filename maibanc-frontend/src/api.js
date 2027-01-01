import axios from 'axios';
import { localToday } from './format';
import { getWorkspaceId } from './workspace';

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL;
const DEV_USER_ID = import.meta.env.VITE_DEV_USER_ID;

// Without a scheme, axios treats this as a relative path and silently
// resolves every request against the current page's own origin instead of
// the API host — every call then 404s against whatever route happens to
// match on that origin, with no error pointing at the real cause.
if (API_BASE_URL && !/^https?:\/\//.test(API_BASE_URL)) {
  throw new Error(
    `VITE_API_BASE_URL must be a full URL starting with http:// or https:// (got "${API_BASE_URL}")`
  );
}

const api = axios.create({
  baseURL: API_BASE_URL,
  headers: {
    'Content-Type': 'application/json',
  },
});

// Registered once, at app startup, by AuthBridge (see App.jsx) with Clerk's
// useAuth().getToken. A fresh token is fetched per request since Clerk's
// session JWTs are short-lived.
let getClerkToken = null;

export function setClerkTokenGetter(fn) {
  getClerkToken = fn;
}

api.interceptors.request.use(async (config) => {
  const token = getClerkToken ? await getClerkToken() : null;
  if (token) {
    config.headers['Authorization'] = `Bearer ${token}`;
  } else if (DEV_USER_ID) {
    // Falls back to the dev bypass only when no signed-in Clerk session
    // exists yet (and only works at all if the backend is NODE_ENV=development).
    config.headers['X-Dev-User-Id'] = DEV_USER_ID;
  }
  const workspaceId = getWorkspaceId();
  if (workspaceId) config.headers['X-Workspace-Id'] = workspaceId;
  // What is due or overspent depends on the day it is here, not on the server.
  config.params = { today: localToday(), ...config.params };
  return config;
});

/**
 * The message to show for a failed request. Our API always answers errors with
 * `{ error: string }`, so anything else (no response, a proxy's 404/502 page)
 * means the request never reached it — which isn't the user's file's fault.
 */
export function describeError(err, fallback) {
  const message = err?.response?.data?.error;
  if (typeof message === 'string') return message;
  if (message) return fallback; // field-level validation details
  return "We can't reach the Maibanc server right now. Nothing is wrong with your file or bank; please try again in a few minutes.";
}

export default api;
