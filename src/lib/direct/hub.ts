/**
 * Direct-mode connection manager: one MQTT client per enabled device connection, straight from the
 * phone to the broker. Does on the phone what the NestJS MqttManagerService + alert rules do on
 * the server:
 *  - subscribes to each connection's topics and feeds messages into the live device store
 *  - records telemetry for the registered device and evaluates the alert thresholds
 *  - publishes LED / power commands to the command topic (same JSON shape as the server)
 */

import type { MqttClient } from 'mqtt/dist/mqtt.esm';
import { commandTemplate, type ConnectionRecord } from '../connections';
import { deviceFeed, type LinkInfo, type LinkState } from '../device-feed';
import { ApiError } from '../errors';
import type { Alert } from '../types';
import { addReading, db, flush, getPassword, loadStore, saveConnections, scheduleSave, type StoredReading } from './store';
import { connectBroker } from './transport';

/** Same thresholds as the server (backend/src/alerts/alerts.service.ts). */
export const ALERT_RULES = [
  { metric: 'temperature', label: 'Temperature', unit: '°C', warn: 35, crit: 40, direction: 'above' },
  { metric: 'humidity', label: 'Humidity', unit: '%', warn: 75, crit: 85, direction: 'above' },
  { metric: 'co2', label: 'CO₂', unit: 'ppm', warn: 1200, crit: 2000, direction: 'above' },
  { metric: 'batteryLevel', label: 'Battery', unit: '%', warn: 20, crit: 10, direction: 'below' },
  { metric: 'rssi', label: 'Signal strength', unit: 'dBm', warn: -85, crit: -92, direction: 'below' },
] as const;
/** Don't raise the same metric again within this window, even after acknowledgement. */
const DEDUPE_MS = 10 * 60_000;

interface Link {
  client: MqttClient | null;
  info: LinkInfo;
  closing: boolean;
}

const links = new Map<string, Link>();
/** Latest open() call per connection, so a slower earlier call can't start a second client. */
const attempts = new Map<string, object>();
let running = false;

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

function setLinkState(c: ConnectionRecord, state: LinkState, error: string | null = null) {
  const info: LinkInfo = {
    connectionId: c.id,
    name: c.name,
    deviceId: c.device.hardwareId,
    state,
    error,
    canCommand: state === 'connected' && !!commandTemplate(c),
    since: new Date().toISOString(),
  };
  const l = links.get(c.id);
  if (l) l.info = info;
  else links.set(c.id, { client: null, info, closing: false });
  deviceFeed.setLink(info);
}

function uniqueTopics(c: ConnectionRecord) {
  return [...new Set(c.topics.map((t) => t.trim()).filter(Boolean))];
}

async function open(c: ConnectionRecord) {
  close(c.id, false);
  if (!c.enabled) return setLinkState(c, 'disabled');
  setLinkState(c, 'connecting');
  const attempt = {};
  attempts.set(c.id, attempt);
  const password = await getPassword(c.id);
  if (!running || attempts.get(c.id) !== attempt) return;

  let client: MqttClient;
  try {
    client = connectBroker({ ...c, password });
  } catch (e) {
    c.lastError = (e as Error).message;
    return setLinkState(c, 'error', c.lastError);
  }
  const link = links.get(c.id)!;
  link.client = client;
  link.closing = false;
  let lastError: string | null = null;

  client.on('connect', () => {
    lastError = null;
    c.lastConnectedAt = new Date().toISOString();
    c.lastError = null;
    void saveConnections();
    setLinkState(c, 'connected');
    client.subscribe(uniqueTopics(c), { qos: c.qos }, (err) => {
      if (err) setLinkState(c, 'error', `Subscribe failed: ${err.message}`);
    });
  });
  client.on('reconnect', () => setLinkState(c, 'reconnecting', lastError));
  client.on('error', (e) => {
    lastError = e.message;
    c.lastError = e.message;
    setLinkState(c, 'error', e.message);
  });
  client.on('close', () => {
    if (link.closing) return;
    const state = links.get(c.id)?.info.state;
    if (state !== 'error') setLinkState(c, 'disconnected', lastError);
  });
  client.on('message', (topic, payload) => onMessage(c, topic, payload));
}

function close(connectionId: string, forget = true) {
  if (forget) attempts.delete(connectionId);
  const l = links.get(connectionId);
  if (!l) return;
  l.closing = true;
  l.client?.removeAllListeners();
  l.client?.end(true);
  l.client = null;
  if (forget) links.delete(connectionId);
}

/* ------------------------------------------------------------------ */
/*  Messages                                                            */
/* ------------------------------------------------------------------ */

function onMessage(c: ConnectionRecord, topic: string, payload: { toString(): string }) {
  const now = Date.now();
  const text = payload.toString();
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    deviceFeed.rejectRaw(topic, text, now);
    return;
  }
  deviceFeed.ingest(topic, data, now, c.id);

  // Remote REPL replies from the firmware (remote_repl.py), matched to the waiting request.
  const m = data as Record<string, unknown> | null;
  if (m && typeof m === 'object' && m.command === 'EXEC' && m.source !== 'dashboard') {
    waiting.get(`${m.device_id}:${m.message_id}`)?.(m);
    return;
  }

  // The device reports its benchmarks in every heartbeat; re-send the saved ones if they differ (like the server).
  if (m && typeof m === 'object' && typeof m.status === 'string' && m.benchmarks && typeof m.benchmarks === 'object') {
    resyncBenchmarks(c, m.benchmarks as Record<string, unknown>);
  }

  // Like the server, only store messages for the device registered on this connection.
  const p = data as Record<string, unknown> | null;
  if (!p || typeof p !== 'object' || p.device_id !== c.device.hardwareId) return;
  const id = c.device.id;
  const rt = (db.runtime[id] ??= { lastSeenAt: null, lastStatus: null, ipAddress: null, firmwareVersion: null, city: null });
  rt.lastSeenAt = now;
  const loc = (p.location ?? {}) as Record<string, unknown>;
  if (typeof loc.local_ip === 'string') rt.ipAddress = loc.local_ip;
  if (typeof loc.city === 'string') rt.city = loc.city;
  const fw = p.firmware ?? p.firmware_version ?? p.fw_version;
  if (typeof fw === 'string') rt.firmwareVersion = fw;
  if (typeof p.status === 'string') rt.lastStatus = p.status.toUpperCase();

  const r: StoredReading = {
    t: now,
    temperature: num(p.temperature),
    humidity: num(p.humidity),
    pressure: num(p.pressure),
    co2: num(p.co2),
    powerW: num(p.power_w ?? p.powerW ?? p.power),
    rssi: num(p.rssi),
    batteryLevel: num(p.battery ?? p.batteryLevel ?? p.battery_level),
  };
  if ([r.temperature, r.humidity, r.pressure, r.co2, r.powerW].some((v) => v !== null)) {
    addReading(id, r);
    evaluateAlerts(c, r, now);
  } else {
    scheduleSave();
  }
}

function evaluateAlerts(c: ConnectionRecord, r: StoredReading, now: number) {
  for (const rule of ALERT_RULES) {
    const value = r[rule.metric];
    if (value === null) continue;
    const breach = (t: number) => (rule.direction === 'above' ? value >= t : value <= t);
    const severity = breach(rule.crit) ? 'critical' : breach(rule.warn) ? 'warning' : null;
    if (!severity) continue;
    const recent = db.alerts.some(
      (a) => a.device?.id === c.device.id && a.metric === rule.metric && (!a.acknowledged || now - Date.parse(a.createdAt) < DEDUPE_MS),
    );
    if (recent) continue;
    const threshold = severity === 'critical' ? rule.crit : rule.warn;
    const alert: Alert = {
      id: `a-${now.toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
      severity,
      metric: rule.metric,
      message: `${c.device.name}: ${rule.label} ${value} ${rule.unit} (${severity} ${rule.direction} ${threshold} ${rule.unit})`,
      value,
      threshold,
      acknowledged: false,
      acknowledgedBy: null,
      acknowledgedAt: null,
      createdAt: new Date(now).toISOString(),
      device: { id: c.device.id, name: c.device.name, hardwareId: c.device.hardwareId, zone: c.device.zone },
    };
    db.alerts.unshift(alert);
    scheduleSave();
  }
}

/* ------------------------------------------------------------------ */
/*  Public API                                                          */
/* ------------------------------------------------------------------ */

/** Connect every enabled connection. Called when the app is in the foreground in direct mode. */
export function startHub() {
  if (running) return;
  running = true;
  // There is no Socket.IO gateway in direct mode; the "socket" is the phone itself.
  deviceFeed.setSocket('connected');
  deviceFeed.setLinks([]);
  // On a cold start the saved devices may not be loaded yet: wait for them, then connect each one.
  void (async () => {
    for (let attempt = 0; running && !db.loaded; attempt++) {
      try {
        await loadStore();
      } catch {
        await new Promise((r) => setTimeout(r, Math.min(10_000, 1000 * 2 ** attempt)));
      }
    }
    if (!running) return;
    for (const c of db.connections) if (!links.has(c.id)) void open(c);
  })();
}

export function stopHub() {
  running = false;
  for (const id of [...links.keys()]) close(id);
  deviceFeed.setSocket('idle');
  // the app is going to the background or signing out: write what was recorded since the last save
  if (db.loaded) void flush();
}

/** Re-apply a connection after it was added, edited or toggled. */
export function refreshConnection(c: ConnectionRecord) {
  if (running) void open(c);
}

export function dropConnection(connectionId: string) {
  close(connectionId);
  deviceFeed.removeLink(connectionId);
}

export function linkState(connectionId: string) {
  return links.get(connectionId)?.info;
}

/** Publish a command exactly like the server does: `{ device_id, ...command }` to the command topic. */
export async function publishCommand(hardwareId: string, command: Record<string, unknown>) {
  const c = db.connections.find((x) => x.device.hardwareId === hardwareId);
  if (!c) throw new ApiError(404, `Unknown device ${hardwareId}`);
  const template = commandTemplate(c);
  if (!template) throw new ApiError(400, 'No command topic configured for this device (set one in Device setup)');
  const l = links.get(c.id);
  if (!l?.client || l.info.state !== 'connected') throw new ApiError(409, 'Broker is not connected');
  const topic = template.replace(/\{device_id\}/g, hardwareId);
  await l.client.publishAsync(topic, JSON.stringify({ device_id: hardwareId, ...command }), { qos: c.qos });
  return { ok: true, topic };
}

/* ------------------------------------------------------------------ */
/*  Power and remote REPL (same messages the SensorOps API publishes)    */
/* ------------------------------------------------------------------ */

let seq = Date.now() % 1_000_000;
/** EXEC requests waiting for the device's reply, keyed by "<hardwareId>:<message_id>". */
const waiting = new Map<string, (reply: Record<string, unknown>) => void>();

export type PowerCommand = 'TURN_ON' | 'TURN_OFF';
/** Commands the firmware acts on (C++ firmware: main/command_handler.cpp). RESTART reboots the board. */
export type DeviceCommand = PowerCommand | 'RESTART';

/** LEDs on the board (firmware led_controller): red, green, blue, white. */
export const LED_NAMES = ['red', 'green', 'blue', 'white'] as const;
/** MANUAL: each LED switched individually (default, all off at boot). AUTO: chase loop. SENSOR: blink against the benchmarks. */
export const LED_MODES = ['MANUAL', 'AUTO', 'SENSOR'] as const;

/** `{"command":"TURN_ON"|"TURN_OFF","message_id",…,"source":"dashboard"}` on the command topic. */
export async function sendPower(hardwareId: string, command: DeviceCommand | 'LED' | 'SET_MODE' | 'SET_BENCHMARKS', extra: Record<string, string | number | null> = {}) {
  const messageId = ++seq;
  const sentAt = new Date();
  const { topic } = await publishCommand(hardwareId, { command, ...extra, message_id: messageId, timestamp: Math.floor(sentAt.getTime() / 1000), source: 'dashboard' });
  return { accepted: true, hardwareId, command, ...extra, messageId, topic, sentAt: sentAt.toISOString() };
}

/** Last time benchmarks were re-sent to a device (hardware id) that reported different ones. */
const benchResentAt = new Map<string, number>();

/**
 * The firmware reports the benchmarks it is using; if they differ from the ones saved on the phone (it was
 * offline, reflashed…), send them again — at most once a minute, like the SensorOps server.
 */
function resyncBenchmarks(c: ConnectionRecord, reported: Record<string, unknown>) {
  const saved = { temperature: c.device.benchmarkTemperature ?? null, humidity: c.device.benchmarkHumidity ?? null };
  if (saved.temperature === null && saved.humidity === null) return; // nothing saved: the device's own values stand
  const same = (a: unknown, b: number | null) => (b === null ? a === null || a === undefined : typeof a === 'number' && Math.abs(a - b) < 0.05);
  if (same(reported.temperature, saved.temperature) && same(reported.humidity, saved.humidity)) return;
  const hw = c.device.hardwareId;
  if (Date.now() - (benchResentAt.get(hw) ?? 0) < 60_000) return;
  benchResentAt.set(hw, Date.now());
  sendPower(hw, 'SET_BENCHMARKS', saved).catch(() => undefined);
}

export interface ExecReply { ok: boolean; output: string; result: string | null; error: string | null; ms: number | null }

/**
 * Remote REPL: publish MicroPython code as `{"command":"EXEC","code":…}` and wait for the firmware's
 * reply (same message_id) on any subscribed topic, normally `<base>/repl`.
 */
export async function execCode(hardwareId: string, code: string, timeoutMs = 15000) {
  const messageId = ++seq;
  const key = `${hardwareId}:${messageId}`;
  const started = Date.now();
  const reply = new Promise<Record<string, unknown> | null>((resolve) => {
    const timer = setTimeout(() => (waiting.delete(key), resolve(null)), timeoutMs);
    waiting.set(key, (r) => (clearTimeout(timer), waiting.delete(key), resolve(r)));
  });
  let topic: string;
  try {
    ({ topic } = await publishCommand(hardwareId, { command: 'EXEC', code, message_id: messageId, timestamp: Math.floor(started / 1000), source: 'dashboard' }));
  } catch (e) {
    waiting.get(key)?.({});
    throw e;
  }
  const p = await reply;
  if (!p) {
    throw new ApiError(
      504,
      `${hardwareId} did not reply within ${Math.round(timeoutMs / 1000)} s. The code was published to ${topic}; the device firmware needs the remote REPL handler to run it and reply, and this phone must be subscribed to the reply topic (e.g. …/repl or …/#).`,
    );
  }
  const str = (v: unknown) => (typeof v === 'string' ? v : v === undefined || v === null ? null : JSON.stringify(v));
  const r: ExecReply = { ok: p.ok !== false && !p.error, output: str(p.output) ?? '', result: str(p.result), error: str(p.error), ms: typeof p.ms === 'number' ? p.ms : null };
  return { hardwareId, messageId, topic, roundTripMs: Date.now() - started, ...r };
}
