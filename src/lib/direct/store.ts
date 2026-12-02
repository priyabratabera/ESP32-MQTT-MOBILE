/**
 * On-device data for direct mode: broker connections, recorded readings and alerts.
 * Replaces the PostgreSQL tables the server would normally keep.
 *
 * Storage backends are injected (./native.ts registers AsyncStorage + SecureStore), which keeps this
 * file free of React Native imports.
 */

import type { ConnectionRecord } from '../connections';
import type { Alert } from '../types';

export interface KV {
  getItem(k: string): Promise<string | null>;
  setItem(k: string, v: string): Promise<void>;
  removeItem(k: string): Promise<void>;
}

const memory = (): KV => {
  const m = new Map<string, string>();
  return {
    getItem: async (k) => m.get(k) ?? null,
    setItem: async (k, v) => void m.set(k, v),
    removeItem: async (k) => void m.delete(k),
  };
};

let kv: KV = memory();
/** Secrets (broker passwords). Backed by the platform keychain/keystore in the app. */
let secrets: KV = memory();

export function setStorage(data: KV, secret: KV) {
  kv = data;
  secrets = secret;
}

/** A stored sample from one device. */
export interface StoredReading {
  t: number;
  temperature: number | null;
  humidity: number | null;
  pressure: number | null;
  co2: number | null;
  powerW: number | null;
  rssi: number | null;
  batteryLevel: number | null;
}

/** What the phone has learned about a device from its messages. */
export interface DeviceRuntime {
  lastSeenAt: number | null;
  lastStatus: string | null;
  ipAddress: string | null;
  firmwareVersion: string | null;
  city: string | null;
}

const K = { connections: 'so.direct.connections', connectionsBackup: 'so.direct.connections.bak', alerts: 'so.direct.alerts', runtime: 'so.direct.runtime' };
/** Readings are stored compactly and split over several keys (see saveReadings). */
const READINGS = { count: 'so.direct.readings2.n', chunk: (i: number) => `so.direct.readings2.${i}`, legacy: 'so.direct.readings' };
const pwKey = (connectionId: string) => `so.direct.pw.${connectionId.replace(/[^\w.-]/g, '_')}`;

/**
 * Everything direct mode keeps on the phone (readings, alerts, device info, connections) stays under
 * this size. When it's reached, the oldest readings are deleted first.
 */
export const STORAGE_LIMIT_BYTES = 2 * 1024 * 1024;
/**
 * Android's AsyncStorage can't read back a single value close to 2 MB (SQLite cursor window), so the
 * readings are written in chunks of this size.
 */
const CHUNK_CHARS = 256 * 1024;
const ALERTS_KEPT = 300;

export interface StorageUsage { bytes: number; limit: number; readings: number; oldest: number | null; pruned: number }
let usage: StorageUsage = { bytes: 0, limit: STORAGE_LIMIT_BYTES, readings: 0, oldest: null, pruned: 0 };
/** Size of the on-phone data as of the last save. */
export const storageUsage = () => usage;

export const db = {
  loaded: false,
  connections: [] as ConnectionRecord[],
  readings: {} as Record<string, StoredReading[]>,
  alerts: [] as Alert[],
  runtime: {} as Record<string, DeviceRuntime>,
};

async function readJson<T>(key: string, fallback: T): Promise<T> {
  try {
    const raw = await kv.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

/**
 * Saved devices and broker settings. Read from the main key, else the backup copy. If storage can't
 * be read at all this throws (instead of returning an empty list), so nothing ever overwrites the
 * saved devices with "no devices".
 */
async function readConnections(): Promise<ConnectionRecord[]> {
  let failure: unknown = null;
  for (const key of [K.connections, K.connectionsBackup]) {
    try {
      const raw = await kv.getItem(key);
      if (raw === null) continue;
      const list = JSON.parse(raw);
      if (Array.isArray(list)) return list as ConnectionRecord[];
    } catch (e) {
      failure = e;
    }
  }
  if (failure) throw failure;
  return [];
}

let loading: Promise<void> | null = null;
/** Load everything direct mode keeps on the phone. Safe to call often; it loads once (and retries after a failure). */
export function loadStore() {
  loading ??= (async () => {
    const [connections, readings, alerts, runtime] = await Promise.all([
      readConnections(),
      loadReadings(),
      readJson(K.alerts, [] as Alert[]),
      readJson(K.runtime, {} as Record<string, DeviceRuntime>),
    ]);
    Object.assign(db, { connections, readings, alerts, runtime, loaded: true });
    usage = { ...usage, bytes: serialize().length + JSON.stringify([alerts, runtime, connections]).length, readings: countReadings(), oldest: oldestReading() };
  })().catch((e) => {
    loading = null; // let the next call try again
    throw e;
  });
  return loading;
}

/** Saved to two keys so one damaged write can't lose the devices. Never runs before the saved list is loaded. */
export async function saveConnections() {
  if (!db.loaded) return;
  const json = JSON.stringify(db.connections);
  await kv.setItem(K.connections, json);
  await kv.setItem(K.connectionsBackup, json);
}

let timer: ReturnType<typeof setTimeout> | null = null;
/** Readings, alerts and device runtime are written at most every 15 s. */
export function scheduleSave() {
  if (timer) return;
  timer = setTimeout(() => {
    timer = null;
    void flush();
  }, 15_000);
}

export async function flush() {
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  db.alerts = db.alerts.slice(0, ALERTS_KEPT);
  const alerts = JSON.stringify(db.alerts);
  const runtime = JSON.stringify(db.runtime);
  const other = alerts.length + runtime.length + JSON.stringify(db.connections).length;
  const { text, pruned } = fitReadings(STORAGE_LIMIT_BYTES - other);
  await Promise.all([saveReadings(text), kv.setItem(K.alerts, alerts), kv.setItem(K.runtime, runtime)]);
  usage = { bytes: other + text.length, limit: STORAGE_LIMIT_BYTES, readings: countReadings(), oldest: oldestReading(), pruned: usage.pruned + pruned };
}

/* ---------------- readings on disk ---------------- */

const FIELDS = ['temperature', 'humidity', 'pressure', 'co2', 'powerW', 'rssi', 'batteryLevel'] as const;
type Packed = Array<number | null>;

/** `[t, temperature, humidity, …]` with trailing nulls dropped — about a third of the size of plain objects. */
function pack(r: StoredReading): Packed {
  const row: Packed = [r.t, ...FIELDS.map((f) => r[f])];
  while (row.length > 1 && row[row.length - 1] === null) row.pop();
  return row;
}

function unpack(row: Packed): StoredReading {
  const r = { t: row[0] as number } as StoredReading;
  FIELDS.forEach((f, i) => (r[f] = (row[i + 1] ?? null) as number | null));
  return r;
}

const serialize = () => JSON.stringify(Object.fromEntries(Object.entries(db.readings).map(([id, list]) => [id, list.map(pack)])));
const countReadings = () => Object.values(db.readings).reduce((n, l) => n + l.length, 0);
function oldestReading() {
  const firsts = Object.values(db.readings).flatMap((l) => (l.length ? [l[0].t] : []));
  return firsts.length ? Math.min(...firsts) : null;
}

/** Serialize the readings, deleting the oldest ones (across all devices) until they fit in `budget` bytes. */
function fitReadings(budget: number) {
  let text = serialize();
  let pruned = 0;
  for (let pass = 0; text.length > budget && pass < 8; pass++) {
    const total = countReadings();
    if (!total) break;
    // drop a little more than the excess (5 % headroom) so this doesn't run on every save
    const drop = Math.min(total, Math.ceil(((text.length - budget * 0.95) / text.length) * total) + 1);
    const times = Object.values(db.readings).flatMap((l) => l.map((r) => r.t)).sort((a, b) => a - b);
    const cutoff = times[drop - 1];
    for (const [id, list] of Object.entries(db.readings)) {
      const kept = list.filter((r) => r.t > cutoff);
      pruned += list.length - kept.length;
      if (kept.length) db.readings[id] = kept;
      else delete db.readings[id];
    }
    text = serialize();
  }
  return { text, pruned };
}

async function saveReadings(text: string) {
  const n = Math.ceil(text.length / CHUNK_CHARS);
  const before = Number((await kv.getItem(READINGS.count)) ?? 0) || 0;
  await Promise.all(Array.from({ length: n }, (_, i) => kv.setItem(READINGS.chunk(i), text.slice(i * CHUNK_CHARS, (i + 1) * CHUNK_CHARS))));
  await kv.setItem(READINGS.count, String(n));
  await Promise.all([...Array.from({ length: Math.max(0, before - n) }, (_, i) => kv.removeItem(READINGS.chunk(n + i))), kv.removeItem(READINGS.legacy)]);
}

async function loadReadings(): Promise<Record<string, StoredReading[]>> {
  try {
    const n = Number((await kv.getItem(READINGS.count)) ?? 0) || 0;
    if (n > 0) {
      const parts = await Promise.all(Array.from({ length: n }, (_, i) => kv.getItem(READINGS.chunk(i))));
      const packed = JSON.parse(parts.join('')) as Record<string, Packed[]>;
      return Object.fromEntries(Object.entries(packed).map(([id, rows]) => [id, rows.map(unpack)]));
    }
    // data saved by an earlier version of the app
    return await readJson(READINGS.legacy, {} as Record<string, StoredReading[]>);
  } catch {
    return {};
  }
}

export const getPassword = (connectionId: string) => secrets.getItem(pwKey(connectionId));
export const setPassword = (connectionId: string, pw: string) => (pw ? secrets.setItem(pwKey(connectionId), pw) : secrets.removeItem(pwKey(connectionId)));

/** Forget everything stored for direct mode on this phone. */
export async function clearStore() {
  await Promise.all([...db.connections.map((c) => secrets.removeItem(pwKey(c.id))), ...Object.values(K).map((k) => kv.removeItem(k))]);
  Object.assign(db, { connections: [], readings: {}, alerts: [], runtime: {} });
  await saveReadings('{}');
  usage = { bytes: 0, limit: STORAGE_LIMIT_BYTES, readings: 0, oldest: null, pruned: 0 };
}

export function addReading(deviceId: string, r: StoredReading) {
  const list = (db.readings[deviceId] ??= []);
  list.push(r);
  scheduleSave();
}
