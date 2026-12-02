import { useQuery } from '@tanstack/react-query';
import { directApi } from './direct/api';
import { ApiError } from './errors';

/**
 * REST client for the NestJS API.
 *
 * The web console hides the JWT in an httpOnly cookie behind a Next.js proxy. A native app has no
 * such proxy, so it calls the API directly with `Authorization: Bearer <token>`. The token itself
 * lives in the platform keychain (see session.tsx) and is handed to this module in memory only.
 */

export { ApiError };

const REQUEST_TIMEOUT_MS = 15_000;

const config: { server: string; token: string | null; direct: boolean; onUnauthorized: () => void } = {
  server: '',
  token: null,
  /** Direct MQTT mode: no server/database; calls are answered on the phone (src/lib/direct/api.ts). */
  direct: false,
  onUnauthorized: () => {},
};

export function configureApi(next: Partial<typeof config>) {
  Object.assign(config, next);
}

export const getServer = () => config.server;

/**
 * Accepts what people type ("192.168.1.20:4000", "https://api.example.com/api/v1/") and returns the
 * bare origin the app works from, e.g. "http://192.168.1.20:4000".
 */
export function normalizeServer(input: string) {
  let s = input.trim().replace(/\/+$/, '');
  s = s.replace(/\/api\/v1$/i, '');
  if (s && !/^https?:\/\//i.test(s)) s = `http://${s}`;
  return s.replace(/\/+$/, '');
}

async function request(url: string, init?: RequestInit) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal });
  } catch (e) {
    const aborted = (e as Error).name === 'AbortError';
    throw new ApiError(0, aborted ? 'The server took too long to respond.' : `Cannot reach ${config.server || 'the server'}. Check the address and your network.`);
  } finally {
    clearTimeout(timer);
  }
}

function messageOf(data: unknown, status: number) {
  const m = (data as { message?: unknown } | null)?.message;
  if (Array.isArray(m)) return String(m[0]);
  if (typeof m === 'string') return m;
  return `Request failed (${status})`;
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  if (config.direct) return directApi<T>(path, init);
  if (!config.server) throw new ApiError(0, 'No server configured');
  const hasBody = init?.body !== undefined;
  const res = await request(`${config.server}/api/v1/${path.replace(/^\//, '')}`, {
    ...init,
    headers: {
      accept: 'application/json',
      ...(hasBody && { 'content-type': 'application/json' }),
      ...(config.token && { authorization: `Bearer ${config.token}` }),
      ...init?.headers,
    },
  });
  if (res.status === 401) {
    config.onUnauthorized();
    throw new ApiError(401, 'Session expired');
  }
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    /* non-JSON body */
  }
  if (!res.ok) throw new ApiError(res.status, messageOf(data, res.status));
  return data as T;
}

export interface LoginResult {
  accessToken: string;
  expiresAt: string;
  user: { id: string; username: string; fullName: string; email?: string; role: string };
}

export async function loginRequest(server: string, username: string, password: string): Promise<LoginResult> {
  const prev = config.server;
  config.server = server;
  try {
    const res = await request(`${server}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ username, password }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new ApiError(res.status, res.status === 429 ? 'Too many attempts. Please wait a minute and try again.' : messageOf(data, res.status));
    }
    if (!data?.accessToken) throw new ApiError(500, 'Unexpected response from the server.');
    return data as LoginResult;
  } finally {
    config.server = prev;
  }
}

/**
 * Polling query with the same shape as the web console's `usePoll`. Built on React Query, so it
 * pauses while the app is in the background (see focusManager wiring in the root layout).
 */
export function usePoll<T>(path: string | null, intervalMs = 5000) {
  const q = useQuery({
    queryKey: ['poll', path],
    queryFn: () => api<T>(path!),
    enabled: !!path,
    refetchInterval: intervalMs || false,
    placeholderData: (prev) => prev,
  });
  return {
    data: q.data,
    error: (q.error as Error | null) ?? undefined,
    loading: q.isLoading,
    refreshing: q.isRefetching,
    refresh: q.refetch,
    updatedAt: q.dataUpdatedAt ? new Date(q.dataUpdatedAt) : null,
  };
}
