/**
 * Direct-mode connection manager: one MQTT client per enabled device connection, straight from the
 * phone to the broker. Does on the phone what the NestJS MqttManagerService + alert rules do on
 * the server:
 *  - subscribes to each connection's topics and feeds messages into the live device store
 *  - records telemetry for the registered device and evaluates the alert thresholds
 *  - publishes LED / power commands to the command topic (same JSON shape as the server)
 */

import type { MqttClient } from 'mqtt/dist/mqtt.esm';
import type { ConnectionRecord } from '../connections';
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
    canCommand: state === 'connected' && !!c.commandTopic,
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
  if (!c.commandTopic) throw new ApiError(400, 'No command topic configured for this device');
  const l = links.get(c.id);
  if (!l?.client || l.info.state !== 'connected') throw new ApiError(409, 'Broker is not connected');
  const topic = c.commandTopic.replace(/\{device_id\}/g, hardwareId);
  await l.client.publishAsync(topic, JSON.stringify({ device_id: hardwareId, ...command }), { qos: c.qos });
  return { ok: true, topic };
}
