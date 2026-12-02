import AsyncStorage from '@react-native-async-storage/async-storage';
import { useQueryClient } from '@tanstack/react-query';
import * as SecureStore from 'expo-secure-store';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { configureApi, loginRequest, normalizeServer, type LoginResult } from './api';
import { DIRECT_USER } from './direct/api';

/**
 * Session state for the app.
 * - Access token + expiry: platform keychain / keystore (expo-secure-store).
 * - API server address and remembered username: AsyncStorage (not secret).
 * - Direct-mode sessions (`direct: true`) skip the SensorOps server and database: the phone talks to
 *   the MQTT brokers itself and keeps its data on the device.
 */

const TOKEN_KEY = 'so.session';
const SERVER_KEY = 'so.server';
const REMEMBER_KEY = 'so.rememberedUser';

interface Stored {
  token: string;
  expiresAt: string;
  user: LoginResult['user'];
  direct?: boolean;
}

interface SessionValue {
  ready: boolean;
  server: string;
  session: Stored | null;
  rememberedUser: string | null;
  /** Set when the API rejected the token, so the login screen can explain why. */
  expired: boolean;
  /** True in direct MQTT mode (no server, no database). */
  direct: boolean;
  signIn: (server: string, username: string, password: string, remember: boolean) => Promise<void>;
  /** Start direct MQTT mode: no server or database; the phone connects to the brokers itself. */
  signInDirect: () => Promise<void>;
  signOut: () => Promise<void>;
}

const Ctx = createContext<SessionValue | null>(null);

export function useSession() {
  const v = useContext(Ctx);
  if (!v) throw new Error('useSession must be used inside <SessionProvider>');
  return v;
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const [ready, setReady] = useState(false);
  const [server, setServer] = useState('');
  const [session, setSession] = useState<Stored | null>(null);
  const [rememberedUser, setRememberedUser] = useState<string | null>(null);
  const [expired, setExpired] = useState(false);

  const clear = useCallback(
    async (why: 'signout' | 'expired') => {
      configureApi({ token: null, direct: false });
      setSession(null);
      setExpired(why === 'expired');
      qc.clear();
      await SecureStore.deleteItemAsync(TOKEN_KEY).catch(() => {});
    },
    [qc],
  );

  // Restore on launch.
  useEffect(() => {
    (async () => {
      try {
        const [srv, remembered, raw] = await Promise.all([
          AsyncStorage.getItem(SERVER_KEY),
          AsyncStorage.getItem(REMEMBER_KEY),
          SecureStore.getItemAsync(TOKEN_KEY),
        ]);
        if (srv) setServer(srv);
        setRememberedUser(remembered);
        configureApi({ server: srv ?? '' });
        if (raw) {
          const s = JSON.parse(raw) as Stored;
          if (Date.parse(s.expiresAt) > Date.now()) {
            configureApi({ token: s.direct ? null : s.token, direct: !!s.direct });
            setSession(s);
          } else {
            await SecureStore.deleteItemAsync(TOKEN_KEY);
          }
        }
      } catch {
        /* corrupt storage: start signed out */
      } finally {
        setReady(true);
      }
    })();
  }, []);

  // Any 401 from the API ends the session.
  useEffect(() => {
    configureApi({ onUnauthorized: () => void clear('expired') });
  }, [clear]);

  // Sign out when the token's lifetime runs out while the app is open.
  useEffect(() => {
    if (!session) return;
    const ms = Date.parse(session.expiresAt) - Date.now();
    const id = setTimeout(() => void clear('expired'), Math.max(0, Math.min(ms, 2_147_000_000)));
    return () => clearTimeout(id);
  }, [session, clear]);

  const signIn = useCallback(async (rawServer: string, username: string, password: string, remember: boolean) => {
    const srv = normalizeServer(rawServer);
    const r = await loginRequest(srv, username.trim(), password);
    const stored: Stored = { token: r.accessToken, expiresAt: r.expiresAt, user: r.user };
    await SecureStore.setItemAsync(TOKEN_KEY, JSON.stringify(stored));
    await AsyncStorage.setItem(SERVER_KEY, srv);
    if (remember) await AsyncStorage.setItem(REMEMBER_KEY, username.trim());
    else await AsyncStorage.removeItem(REMEMBER_KEY);
    configureApi({ server: srv, token: r.accessToken, direct: false });
    setServer(srv);
    setRememberedUser(remember ? username.trim() : null);
    setExpired(false);
    setSession(stored);
  }, []);

  const signInDirect = useCallback(async () => {
    // No server to issue a token; the session just remembers that direct mode is on.
    const stored: Stored = { token: 'direct', expiresAt: new Date(Date.now() + 3650 * 24 * 3600_000).toISOString(), user: DIRECT_USER, direct: true };
    await SecureStore.setItemAsync(TOKEN_KEY, JSON.stringify(stored));
    configureApi({ token: null, direct: true });
    setExpired(false);
    setSession(stored);
  }, []);

  const signOut = useCallback(() => clear('signout'), [clear]);

  const direct = !!session?.direct;
  const value = useMemo(
    () => ({ ready, server, session, rememberedUser, expired, direct, signIn, signInDirect, signOut }),
    [ready, server, session, rememberedUser, expired, direct, signIn, signInDirect, signOut],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
