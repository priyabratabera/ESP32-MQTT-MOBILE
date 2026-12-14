/**
 * Direct mode's stand-in for the NestJS REST API: answers the same routes the screens call, from
 * data kept on the phone (./store.ts) and the live broker connections (./hub.ts). No database.
 */

import type { ConnectionRecord } from '../connections';
import { deviceFeed } from '../device-feed';
import { ApiError } from '../errors';
import type { Alert, Device, DeviceType, Range, Reading, SeriesPoint, Summary, User } from '../types';
import { ALERT_RULES, LED_MODES, LED_NAMES, dropConnection, execCode, publishCommand, refreshConnection, sendPower } from './hub';
import { db, flush, getPassword, loadStore, saveConnections, setPassword, type StoredReading } from './store';
import { testBroker, type BrokerSettings } from './transport';

export const DIRECT_USER: User & { email: string } = {
  id: 'local-user',
  username: 'local',
  fullName: 'Local Operator',
  email: '',
  role: 'admin',
  lastLoginAt: null,
};

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
/** Same as the server's cron: no message for 2 minutes ⇒ offline. */
const OFFLINE_AFTER_MS = 2 * MIN;
const STARTED = Date.now();

const r2 = (v: number) => Math.round(v * 100) / 100;
const newId = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
const iso = (t: number | null | undefined) => (t ? new Date(t).toISOString() : null);

/* ------------------------------------------------------------------ */
/*  Devices                                                             */
/* ------------------------------------------------------------------ */

function lastWith(list: StoredReading[] | undefined, k: keyof StoredReading) {
  if (!list) return null;
  for (let i = list.length - 1; i >= 0; i--) if (list[i][k] !== null) return list[i][k] as number;
  return null;
}

function toDevice(c: ConnectionRecord, now: number): Device {
  const d = c.device;
  const rt = db.runtime[d.id];
  const list = db.readings[d.id];
  const last = list?.[list.length - 1];
  const seen = rt?.lastSeenAt ?? null;
  const fresh = !!seen && now - seen < OFFLINE_AFTER_MS && rt?.lastStatus !== 'OFFLINE';
  const alerting = db.alerts.some((a) => a.device?.id === d.id && !a.acknowledged && a.severity !== 'info');
  return {
    id: d.id,
    hardwareId: d.hardwareId,
    name: d.name,
    type: d.type,
    location: d.location || rt?.city || '',
    zone: d.zone || 'Default',
    firmwareVersion: rt?.firmwareVersion ?? '—',
    ipAddress: rt?.ipAddress ?? undefined,
    status: !fresh ? 'offline' : alerting ? 'warning' : 'online',
    batteryLevel: lastWith(list, 'batteryLevel'),
    rssi: lastWith(list, 'rssi'),
    lastSeenAt: iso(seen),
    benchmarkTemperature: d.benchmarkTemperature ?? null,
    benchmarkHumidity: d.benchmarkHumidity ?? null,
    latest: last
      ? { temperature: last.temperature, humidity: last.humidity, pressure: last.pressure, co2: last.co2, powerW: last.powerW, recordedAt: new Date(last.t).toISOString() }
      : null,
  };
}

/* ------------------------------------------------------------------ */
/*  Telemetry                                                           */
/* ------------------------------------------------------------------ */

const BUCKET: Record<Range, { span: number; step: number }> = {
  '1h': { span: HOUR, step: MIN },
  '6h': { span: 6 * HOUR, step: 5 * MIN },
  '24h': { span: DAY, step: 15 * MIN },
  '7d': { span: 7 * DAY, step: 2 * HOUR },
};

function series(range: Range, deviceId: string | null, now: number): SeriesPoint[] {
  const { span, step } = BUCKET[range] ?? BUCKET['24h'];
  const from = now - span;
  const buckets = new Map<number, StoredReading[]>();
  for (const [id, list] of Object.entries(db.readings)) {
    if (deviceId && id !== deviceId) continue;
    if (!db.connections.some((c) => c.device.id === id)) continue;
    for (const r of list) {
      if (r.t < from) continue;
      const b = Math.floor(r.t / step) * step;
      (buckets.get(b) ?? buckets.set(b, []).get(b)!).push(r);
    }
  }
  const avg = (rs: StoredReading[], k: keyof StoredReading) => {
    const xs = rs.map((r) => r[k]).filter((x): x is number => x !== null);
    return xs.length ? r2(xs.reduce((a, b) => a + b, 0) / xs.length) : null;
  };
  return [...buckets.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([b, rs]) => {
      const w = avg(rs, 'powerW');
      return {
        bucket: new Date(b).toISOString(),
        temperature: avg(rs, 'temperature'),
        humidity: avg(rs, 'humidity'),
        pressure: avg(rs, 'pressure'),
        co2: avg(rs, 'co2'),
        power: w === null ? null : r2(w / 1000),
        samples: rs.length,
      };
    });
}

function latest(limit: number, deviceId: string | null): Reading[] {
  const out: Reading[] = [];
  for (const c of db.connections) {
    const d = c.device;
    if (deviceId && d.id !== deviceId) continue;
    const list = db.readings[d.id] ?? [];
    for (const r of list.slice(-limit)) {
      out.push({ id: `${d.id}-${r.t}`, ...r, recordedAt: new Date(r.t).toISOString(), deviceId: d.id, deviceName: d.name, hardwareId: d.hardwareId, zone: d.zone });
    }
  }
  return out.sort((a, b) => b.recordedAt.localeCompare(a.recordedAt)).slice(0, limit);
}

function summary(now: number): Summary {
  const list = db.connections.map((c) => toDevice(c, now));
  const live = list.filter((d) => d.status !== 'offline');
  const at = (k: 'temperature' | 'humidity' | 'co2', t: number) => {
    const xs = db.connections
      .map((c) => (db.readings[c.device.id] ?? []).filter((r) => r.t <= t && r.t > t - 10 * MIN && r[k] !== null).pop()?.[k] ?? null)
      .filter((x): x is number => x !== null);
    return xs.length ? r2(xs.reduce((a, b) => a + b, 0) / xs.length) : null;
  };
  const open = db.alerts.filter((a) => !a.acknowledged);
  const all = Object.values(db.readings).flat();
  const batt = list.map((d) => d.batteryLevel).filter((x): x is number => x !== null);
  const zones = [...new Set(list.map((d) => d.zone))];
  const types = [...new Set(list.map((d) => d.type))];
  return {
    fleet: {
      total: list.length,
      online: list.filter((d) => d.status === 'online').length,
      warning: list.filter((d) => d.status === 'warning').length,
      offline: list.filter((d) => d.status === 'offline').length,
      avgBattery: batt.length ? Math.round(batt.reduce((a, b) => a + b, 0) / batt.length) : 0,
      avgRssi: live.length ? Math.round(live.reduce((a, d) => a + (d.rssi ?? 0), 0) / live.length) : 0,
    },
    environment: {
      temperature: at('temperature', now), temperaturePrev: at('temperature', now - HOUR),
      humidity: at('humidity', now), humidityPrev: at('humidity', now - HOUR),
      co2: at('co2', now), co2Prev: at('co2', now - HOUR),
    },
    power: { totalKw: r2(live.reduce((a, d) => a + (d.latest?.powerW ?? 0), 0) / 1000) },
    alerts: {
      critical: open.filter((a) => a.severity === 'critical').length,
      warning: open.filter((a) => a.severity === 'warning').length,
      info: open.filter((a) => a.severity === 'info').length,
      total: open.length,
    },
    throughput: { last24h: all.filter((r) => r.t > now - DAY).length, last1m: all.filter((r) => r.t > now - MIN).length, total: all.length },
    uptime24h: 0,
    byZone: zones.map((zone) => ({ zone, total: list.filter((d) => d.zone === zone).length, active: list.filter((d) => d.zone === zone && d.status !== 'offline').length })),
    byType: types.map((type) => ({ type, count: list.filter((d) => d.type === type).length })),
    generatedAt: new Date(now).toISOString(),
  };
}

/* ------------------------------------------------------------------ */
/*  Connections                                                         */
/* ------------------------------------------------------------------ */

type Body = Record<string, unknown>;
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

const BROKER_KEYS = [
  'name', 'protocol', 'host', 'port', 'path', 'clientId', 'username', 'rejectUnauthorized', 'certificateMode', 'caCert', 'alpn',
  'mqttVersion', 'connectTimeoutSec', 'keepAliveSec', 'autoReconnect', 'reconnectPeriodMs', 'topics', 'qos', 'commandTopic', 'enabled',
] as const;

async function saveConnection(body: Body, existing?: ConnectionRecord) {
  const hardwareId = body.deviceId !== undefined ? str(body.deviceId) : existing?.device.hardwareId ?? '';
  if (!hardwareId) throw new ApiError(400, 'deviceId is required');
  if (db.connections.some((c) => c.device.hardwareId === hardwareId && c.id !== existing?.id)) {
    throw new ApiError(409, `Device ${hardwareId} is already registered`);
  }
  const prev: Partial<ConnectionRecord> = existing ?? {};
  const next = {
    ...prev,
    id: existing?.id ?? newId('c'),
    enabled: existing?.enabled ?? true,
    lastConnectedAt: existing?.lastConnectedAt ?? null,
    lastError: null,
    hasPassword: existing?.hasPassword ?? false,
    path: existing?.path ?? '/mqtt',
    device: {
      id: existing?.device.id ?? newId('d'),
      hardwareId,
      name: body.deviceName !== undefined ? str(body.deviceName) || hardwareId : existing?.device.name ?? hardwareId,
      type: (body.deviceType as DeviceType | undefined) ?? existing?.device.type ?? 'environmental',
      location: body.location !== undefined ? str(body.location) : existing?.device.location ?? '',
      zone: body.zone !== undefined ? str(body.zone) || 'Default' : existing?.device.zone ?? 'Default',
      status: 'offline',
      lastSeenAt: null,
    },
  } as ConnectionRecord;
  for (const k of BROKER_KEYS) if (body[k] !== undefined) (next as unknown as Record<string, unknown>)[k] = body[k];
  if (typeof body.password === 'string') {
    await setPassword(next.id, body.password);
    next.hasPassword = !!body.password;
  }
  db.connections = existing ? db.connections.map((c) => (c.id === existing.id ? next : c)) : [...db.connections, next];
  await saveConnections();
  refreshConnection(next);
  return next;
}

async function removeConnection(id: string) {
  const c = db.connections.find((x) => x.id === id);
  if (!c) throw new ApiError(404, 'Connection not found');
  dropConnection(id);
  db.connections = db.connections.filter((x) => x.id !== id);
  delete db.readings[c.device.id];
  delete db.runtime[c.device.id];
  db.alerts = db.alerts.filter((a) => a.device?.id !== c.device.id);
  await setPassword(id, '');
  await saveConnections();
  await flush();
}

/* ------------------------------------------------------------------ */
/*  Router                                                              */
/* ------------------------------------------------------------------ */

export async function directApi<T>(rawPath: string, init?: RequestInit): Promise<T> {
  await loadStore();
  const method = (init?.method ?? 'GET').toUpperCase();
  const [pathPart, query = ''] = rawPath.replace(/^\//, '').split('?');
  const q = new URLSearchParams(query);
  const seg = pathPart.split('/').filter(Boolean);
  const body: Body = typeof init?.body === 'string' ? JSON.parse(init.body) : {};
  const now = Date.now();
  const find = (id: string) => {
    const c = db.connections.find((x) => x.id === id);
    if (!c) throw new ApiError(404, 'Connection not found');
    return c;
  };

  const res = await (async (): Promise<unknown> => {
    const [a, b, c2, d] = seg;
    if (method === 'GET' && a === 'auth' && b === 'me') return DIRECT_USER;
    if (method === 'GET' && a === 'health') return { status: 'ok', database: 'none (direct MQTT mode)', dbLatencyMs: 0, uptimeSec: Math.round((now - STARTED) / 1000) };
    if (method === 'GET' && a === 'dashboard' && b === 'summary') return summary(now);
    if (method === 'GET' && a === 'devices') {
      if (!b) return db.connections.map((c) => toDevice(c, now));
      const c = db.connections.find((x) => x.device.id === b);
      if (!c) throw new ApiError(404, 'Device not found');
      return toDevice(c, now);
    }
    if (method === 'PUT' && a === 'devices' && b && c2 === 'benchmarks') {
      // like the API's PUT /devices/:id/benchmarks: number = set, null = clear, missing = keep;
      // saved on the phone and published as {"command":"SET_BENCHMARKS",…} (the firmware keeps them in flash)
      const seenOn = Object.entries(deviceFeed.getState().seenOnLink).find(([, ids]) => ids.includes(b))?.[0];
      const conn = db.connections.find((x) => x.device.hardwareId === b || x.device.id === b) ?? db.connections.find((x) => x.id === seenOn);
      if (!conn) throw new ApiError(404, `Device ${b} not found`);
      const read = (key: 'temperature' | 'humidity', lo: number, hi: number) => {
        if (!(key in body)) return undefined;
        const v = (body as Record<string, unknown>)[key];
        if (v === null) return null;
        if (typeof v !== 'number' || !Number.isFinite(v) || v < lo || v > hi || Math.round(v * 10) !== v * 10) {
          throw new ApiError(400, `${key} must be a number from ${lo} to ${hi} with at most one decimal, or null`);
        }
        return v;
      };
      const t = read('temperature', -40, 80);
      const h = read('humidity', 0, 100);
      if (t !== undefined) conn.device.benchmarkTemperature = t;
      if (h !== undefined) conn.device.benchmarkHumidity = h;
      await saveConnections();
      const saved = { temperature: conn.device.benchmarkTemperature ?? null, humidity: conn.device.benchmarkHumidity ?? null };
      try {
        const sent = await sendPower(conn.device.hardwareId, 'SET_BENCHMARKS', saved);
        return { saved, sentToDevice: true, messageId: sent.messageId, topic: sent.topic };
      } catch (e) {
        return { saved, sentToDevice: false, error: (e as Error).message };
      }
    }
    if (method === 'POST' && a === 'devices' && b && (c2 === 'on' || c2 === 'off' || c2 === 'exec' || c2 === 'restart' || c2 === 'leds' || c2 === 'led-mode')) {
      // `b` is the hardware id (e.g. ESP32-001) or the device id, like the API's /devices/:id/on|off|exec|restart|leds/:led/:state|led-mode/:mode
      // …or the device_id the ESP32 reports, when it differs from the one saved in setup: use the connection it arrived on.
      const seenOn = Object.entries(deviceFeed.getState().seenOnLink).find(([, ids]) => ids.includes(b))?.[0];
      const conn = db.connections.find((x) => x.device.hardwareId === b || x.device.id === b) ?? db.connections.find((x) => x.id === seenOn);
      if (!conn) throw new ApiError(404, `Device ${b} not found`);
      const hw = conn.device.hardwareId;
      if (c2 === 'exec') {
        const code = str(body.code);
        if (!code.trim() || code.length > 4000) throw new ApiError(400, 'Code must be 1–4000 characters');
        const timeoutMs = Math.min(60000, Math.max(1000, Number(body.timeoutMs) || 15000));
        return execCode(hw, code, timeoutMs);
      }
      if (c2 === 'leds') {
        // one LED (MANUAL mode only): {"command":"LED","led":"white","state":"ON"}; the firmware acks with "mode" and "leds"
        const name = (d ?? '').toLowerCase();
        const s = (seg[4] ?? '').toUpperCase();
        if (!(LED_NAMES as readonly string[]).includes(name)) throw new ApiError(400, `led must be one of ${LED_NAMES.join(', ')}`);
        if (s !== 'ON' && s !== 'OFF') throw new ApiError(400, 'state must be on or off');
        return sendPower(hw, 'LED', { led: name, state: s });
      }
      if (c2 === 'led-mode') {
        // MANUAL / AUTO (chase loop) / SENSOR (reserved); the firmware turns every LED off on a change
        const m = (d ?? '').toUpperCase();
        if (!(LED_MODES as readonly string[]).includes(m)) throw new ApiError(400, `mode must be one of ${LED_MODES.join(', ')}`);
        return sendPower(hw, 'SET_MODE', { mode: m });
      }
      // RESTART: the C++ firmware acknowledges on <base>/ack, publishes OFFLINE, reboots and comes back ONLINE
      return sendPower(hw, c2 === 'restart' ? 'RESTART' : c2 === 'on' ? 'TURN_ON' : 'TURN_OFF');
    }
    if (method === 'GET' && a === 'telemetry' && b === 'series') return series((q.get('range') ?? '24h') as Range, q.get('deviceId'), now);
    if (method === 'GET' && a === 'telemetry' && b === 'latest') return latest(Math.min(500, Math.max(1, Number(q.get('limit') ?? 25))), q.get('deviceId'));
    if (method === 'GET' && a === 'alerts' && b === 'rules') return ALERT_RULES;
    if (method === 'GET' && a === 'alerts') {
      const all = q.get('status') === 'all';
      return db.alerts.filter((x) => all || !x.acknowledged).slice(0, Number(q.get('limit') ?? 50));
    }
    if (method === 'PATCH' && a === 'alerts' && c2 === 'acknowledge') {
      const al = db.alerts.find((x) => x.id === b);
      if (!al) throw new ApiError(404, 'Alert not found');
      Object.assign(al, { acknowledged: true, acknowledgedBy: DIRECT_USER.username, acknowledgedAt: new Date().toISOString() } satisfies Partial<Alert>);
      await flush();
      return al;
    }
    if (a === 'mqtt' && b === 'connections') {
      if (method === 'GET') return db.connections;
      if (method === 'POST' && !c2) return saveConnection(body);
      if (method === 'POST' && d === 'enabled') {
        const c = find(c2);
        c.enabled = seg[4] === 'true';
        await saveConnections();
        refreshConnection(c);
        return { ok: true };
      }
      if (method === 'PATCH' && c2) return saveConnection(body, find(c2));
      if (method === 'DELETE' && c2) return removeConnection(c2).then(() => ({ ok: true }));
    }
    if (method === 'POST' && a === 'mqtt' && b === 'test') {
      const { connectionId, ...settings } = body as Body & { connectionId?: string };
      const password = typeof settings.password === 'string' ? settings.password : connectionId ? await getPassword(connectionId) : null;
      return testBroker({ ...(settings as unknown as BrokerSettings), password });
    }
    if (method === 'POST' && a === 'mqtt' && b === 'commands') return publishCommand(str(body.deviceId), (body.command ?? {}) as Record<string, unknown>);
    if (method === 'POST' && a === 'auth' && b === 'socket-ticket') return { ticket: 'direct', expiresIn: 60 };
    throw new ApiError(404, `Not available in direct MQTT mode: ${method} /${pathPart}`);
  })();
  // Hand screens a copy so they can't mutate stored state.
  return JSON.parse(JSON.stringify(res ?? null)) as T;
}
