/**
 * Device feed — live device state for the dashboard (Zustand store).
 *
 * Data path: ESP32 → MQTT broker → NestJS (MQTT.js) → Socket.IO /live → `useLiveConnection()` → this store.
 * Messages are classified by shape (telemetry has temperature/humidity, status has `status`),
 * so telemetry and status may share a topic or use separate ones.
 */

import { createStore, useStore } from 'zustand';

/* ----------------------------- Payloads ----------------------------- */

export interface TelemetryPayload {
  sensor_type?: string;
  device_id: string;
  rssi?: number;
  location?: { local_ip?: string; region?: string; country?: string; city?: string };
  humidity?: number;
  temperature?: number;
  timestamp?: number;
  message_id?: number;
  wifi_connected?: boolean;
}

export interface StatusPayload {
  device_id: string;
  status: string;
  message_id?: number;
  timestamp?: number;
}

/** Commands the UI emits. Adjust here to match your firmware's command schema. */
export type DeviceCommand =
  | { device_id: string; command: 'power'; state: 'ON' | 'OFF' } // → POST /devices/:id/on|off → {"command":"TURN_ON"|"TURN_OFF"}
  | { device_id: string; command: 'led'; led: LedId; state: 'ON' | 'OFF' };

export interface CommandTransport {
  publish: (deviceId: string, command: DeviceCommand) => void | Promise<void>;
}

/* ------------------------------ State ------------------------------- */

export const LEDS = [
  { id: 'red', label: 'Red LED', color: '#f43f5e' },
  { id: 'green', label: 'Green LED', color: '#22c55e' },
  { id: 'blue', label: 'Blue LED', color: '#3b82f6' },
  { id: 'yellow', label: 'Yellow LED', color: '#facc15' },
] as const;
export type LedId = (typeof LEDS)[number]['id'];

/** `explicit`: the state was confirmed by a command, an ack or an ON/OFF status (not inferred from activity). */
export type Switch = { state: 'on' | 'off' | 'unknown'; pending: boolean; error?: string; explicit?: boolean };

/**
 * A device that is online and reporting is on — unless it was explicitly switched off (heartbeats keep
 * arriving after TURN_OFF, so they must not flip it back) or a command is in flight.
 */
function inferOn(p: Switch): Switch {
  if (p.pending || (p.explicit && p.state === 'off')) return p;
  return p.state === 'on' ? p : { state: 'on', pending: false };
}
export type BrokerState = 'not_configured' | 'connecting' | 'connected' | 'disconnected';
export type LinkState = 'connecting' | 'connected' | 'reconnecting' | 'disconnected' | 'error' | 'disabled';
export type SocketState = 'idle' | 'connecting' | 'connected' | 'error';

/** Backend MQTT client status for one device connection. */
export interface LinkInfo {
  connectionId: string;
  name: string;
  deviceId: string;
  state: LinkState;
  error: string | null;
  canCommand: boolean;
  since: string;
}

export interface Sample {
  t: number;
  temperature?: number;
  humidity?: number;
}

export interface DeviceState {
  deviceId: string;
  sensorType?: string;
  status?: string;
  statusAt?: number;
  telemetry?: TelemetryPayload;
  telemetryAt?: number;
  lastMessageId?: number;
  deviceTimestamp?: number;
  history: Sample[];
  power: Switch;
  leds: Record<LedId, Switch>;
}

export interface LogEntry {
  seq: number;
  kind: 'telemetry' | 'status' | 'command' | 'rejected';
  topic: string;
  deviceId?: string;
  receivedAt: number;
  payload: unknown;
  note?: string;
}

export interface FeedState {
  socket: SocketState;
  socketError?: string;
  links: Record<string, LinkInfo>;
  /** device_id values actually received on each connection (to spot ID mismatches). */
  seenOnLink: Record<string, string[]>;
  devices: Record<string, DeviceState>;
  order: string[];
  log: LogEntry[];
}

/** No data for this long ⇒ telemetry is considered stale. */
export const STALE_AFTER_MS = 30_000;
const HISTORY_LIMIT = 1000;
const LOG_LIMIT = 50;

const store = createStore<FeedState>(() => ({ socket: 'idle', links: {}, seenOnLink: {}, devices: {}, order: [], log: [] }));
let transport: CommandTransport | null = null;
let seq = 0;
// read-through accessor so the reducers below stay plain functions
const S = () => store.getState();

function emit(next: FeedState) {
  store.setState(next, true);
}

function blankDevice(deviceId: string): DeviceState {
  const unknown: Switch = { state: 'unknown', pending: false };
  return {
    deviceId,
    history: [],
    power: { ...unknown },
    leds: { red: { ...unknown }, green: { ...unknown }, blue: { ...unknown }, yellow: { ...unknown } },
  };
}

function log(entry: Omit<LogEntry, 'seq' | 'receivedAt'>, receivedAt = Date.now()): LogEntry[] {
  return [{ ...entry, seq: ++seq, receivedAt }, ...S().log].slice(0, LOG_LIMIT);
}

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

function upsert(deviceId: string, patch: (d: DeviceState) => DeviceState) {
  const existing = S().devices[deviceId] ?? blankDevice(deviceId);
  return {
    devices: { ...S().devices, [deviceId]: patch(existing) },
    order: S().order.includes(deviceId) ? S().order : [...S().order, deviceId],
  };
}

/** Feed one decoded MQTT message into the store. */
function ingest(topic: string, payload: unknown, receivedAt: number = Date.now(), connectionId?: string) {
  const p = payload as Record<string, unknown> | null;
  if (!p || typeof p !== 'object' || typeof p.device_id !== 'string' || !p.device_id) {
    emit({ ...S(), log: log({ kind: 'rejected', topic, payload, note: 'Missing device_id' }, receivedAt) });
    return;
  }
  const now = receivedAt;
  const deviceId = p.device_id;
  if (connectionId) {
    const seen = S().seenOnLink[connectionId] ?? [];
    if (!seen.includes(deviceId)) emit({ ...S(), seenOnLink: { ...S().seenOnLink, [connectionId]: [...seen, deviceId].slice(-10) } });
  }

  // Commands: our own TURN_ON / TURN_OFF echoed back by the broker (source "dashboard"), or the
  // device acknowledging one. An ack that is not an error confirms the new power state.
  if (typeof p.command === 'string') {
    const cmd = p.command.toUpperCase();
    const echo = p.source === 'dashboard';
    const failed = typeof p.status === 'string' && /FAIL|ERROR|REJECT/i.test(p.status);
    const power = cmd === 'TURN_ON' ? 'on' : cmd === 'TURN_OFF' ? 'off' : null;
    emit({
      ...S(),
      ...(!echo && power && !failed ? upsert(deviceId, (d) => ({ ...d, power: { state: power, pending: false, explicit: true } })) : {}),
      log: log({ kind: 'command', topic, deviceId, payload, note: echo ? 'Delivered via broker' : failed ? 'Device reported failure' : 'Device acknowledged' }, receivedAt),
    });
    return;
  }

  if (typeof p.status === 'string') {
    const s = p as unknown as StatusPayload;
    const upper = s.status.toUpperCase();
    emit({
      ...S(),
      ...upsert(deviceId, (d) => ({
        ...d,
        status: upper,
        statusAt: now,
        lastMessageId: isNum(s.message_id) ? s.message_id : d.lastMessageId,
        deviceTimestamp: isNum(s.timestamp) ? s.timestamp : d.deviceTimestamp,
        power:
          upper === 'STANDBY' || upper === 'OFF' || upper === 'POWER_OFF'
            ? { state: 'off', pending: false, explicit: true }
            : upper === 'ON' || upper === 'POWER_ON' || upper === 'ACTIVE'
              ? { state: 'on', pending: false, explicit: true }
              : upper === 'OFFLINE' || upper === 'DISCONNECTED'
                ? { state: 'unknown', pending: false }
                : inferOn(d.power), // ONLINE / heartbeat
      })),
      log: log({ kind: 'status', topic, deviceId, payload }, receivedAt),
    });
    return;
  }

  if (isNum(p.temperature) || isNum(p.humidity)) {
    const t = p as unknown as TelemetryPayload;
    emit({
      ...S(),
      ...upsert(deviceId, (d) => ({
        ...d,
        sensorType: t.sensor_type ?? d.sensorType,
        telemetry: { ...d.telemetry, ...t, location: { ...d.telemetry?.location, ...t.location } },
        telemetryAt: now,
        power: inferOn(d.power),
        lastMessageId: isNum(t.message_id) ? t.message_id : d.lastMessageId,
        deviceTimestamp: isNum(t.timestamp) ? t.timestamp : d.deviceTimestamp,
        history: [...d.history, { t: now, temperature: t.temperature, humidity: t.humidity }].slice(-HISTORY_LIMIT),
      })),
      log: log({ kind: 'telemetry', topic, deviceId, payload }, receivedAt),
    });
    return;
  }

  emit({ ...S(), log: log({ kind: 'rejected', topic, deviceId, payload, note: 'Unrecognised payload shape' }, receivedAt) });
}

async function sendCommand(command: DeviceCommand) {
  const id = command.device_id;
  const key = command.command === 'power' ? 'power' : command.led;
  const setSwitch = (s: Switch) =>
    upsert(id, (d) => (key === 'power' ? { ...d, power: s } : { ...d, leds: { ...d.leds, [key]: s } }));

  if (!transport) return;
  const current = key === 'power' ? S().devices[id]?.power : S().devices[id]?.leds[key as LedId];
  emit({ ...S(), ...setSwitch({ state: current?.state ?? 'unknown', pending: true }), log: log({ kind: 'command', topic: 'outgoing', deviceId: id, payload: command }) });
  try {
    await transport.publish(id, command);
    const on = command.state === 'ON';
    emit({ ...S(), ...setSwitch({ state: on ? 'on' : 'off', pending: false, explicit: true }) });
  } catch (e) {
    emit({ ...S(), ...setSwitch({ state: current?.state ?? 'unknown', pending: false, error: (e as Error).message }) });
  }
}

export const deviceFeed = {
  ingest,
  sendCommand,
  /** Record a payload that was not valid JSON. */
  rejectRaw(topic: string, raw: unknown, receivedAt = Date.now()) {
    emit({ ...S(), log: log({ kind: 'rejected', topic, payload: raw, note: 'Not valid JSON' }, receivedAt) });
  },
  /** Forget everything (used on sign-out). */
  reset() {
    emit({ socket: 'idle', links: {}, seenOnLink: {}, devices: {}, order: [], log: [] });
  },
  /** Merge stored readings (e.g. last minutes from the DB) into a device's session history. */
  seedHistory(deviceId: string, samples: Sample[]) {
    if (!samples.length) return;
    emit({
      ...S(),
      ...upsert(deviceId, (d) => {
        const byT = new Map<number, Sample>();
        for (const s of [...samples, ...d.history]) byT.set(s.t, s);
        return { ...d, history: [...byT.values()].sort((a, b) => a.t - b.t).slice(-HISTORY_LIMIT) };
      }),
    });
  },
  setSocket(socket: SocketState, socketError?: string) {
    emit({ ...S(), socket, socketError });
  },
  setLink(info: LinkInfo) {
    emit({ ...S(), links: { ...S().links, [info.connectionId]: info } });
  },
  setLinks(list: LinkInfo[]) {
    emit({ ...S(), links: Object.fromEntries(list.map((l) => [l.connectionId, l])) });
  },
  removeLink(connectionId: string) {
    const { [connectionId]: gone, ...rest } = S().links;
    const { [connectionId]: _seen, ...seenRest } = S().seenOnLink;
    const devices = { ...S().devices };
    if (gone) delete devices[gone.deviceId];
    emit({ ...S(), links: rest, seenOnLink: seenRest, devices, order: S().order.filter((d) => d !== gone?.deviceId) });
  },
  setCommandTransport(t: CommandTransport | null) {
    transport = t;
  },
  getState: () => S(),
  subscribe: store.subscribe,
};

/** Aggregate broker status across all configured device connections. */
export function brokerSummary(s: FeedState): BrokerState {
  const links = Object.values(s.links).filter((l) => l.state !== 'disabled');
  if (!links.length) return 'not_configured';
  if (s.socket !== 'connected') return s.socket === 'error' ? 'disconnected' : 'connecting';
  if (links.some((l) => l.state === 'connected')) return 'connected';
  if (links.some((l) => l.state === 'connecting' || l.state === 'reconnecting')) return 'connecting';
  return 'disconnected';
}

/**
 * device_id values received on a connection that don't match the device registered on it —
 * almost always a typo in the registered Device ID.
 */
export function mismatchedIds(s: FeedState, link: LinkInfo | undefined): string[] {
  if (!link) return [];
  return (s.seenOnLink[link.connectionId] ?? []).filter((id) => id !== link.deviceId);
}

export function linkFor(s: FeedState, deviceId: string | undefined) {
  if (!deviceId) return undefined;
  // the configured hardware id, else the connection this device_id actually arrived on (id mismatch)
  return Object.values(s.links).find((l) => l.deviceId === deviceId) ?? Object.values(s.links).find((l) => s.seenOnLink[l.connectionId]?.includes(deviceId));
}

export function useDeviceFeed<T = FeedState>(selector?: (s: FeedState) => T): T {
  return useStore(store, selector ?? ((s) => s as unknown as T));
}

/* --------------------------- Derived values ------------------------- */

/** Dew point (°C), Magnus–Tetens approximation. */
export function dewPoint(t: number, rh: number) {
  const a = 17.62;
  const b = 243.12;
  const g = Math.log(Math.max(rh, 0.1) / 100) + (a * t) / (b + t);
  return (b * g) / (a - g);
}

/** Heat index / apparent temperature (°C), NOAA Rothfusz regression with the simple formula below 26.7 °C. */
export function heatIndex(t: number, rh: number) {
  const f = (t * 9) / 5 + 32;
  let hi = 0.5 * (f + 61 + (f - 68) * 1.2 + rh * 0.094);
  if ((hi + f) / 2 >= 80) {
    hi = -42.379 + 2.04901523 * f + 10.14333127 * rh - 0.22475541 * f * rh - 0.00683783 * f * f - 0.05481717 * rh * rh +
      0.00122874 * f * f * rh + 0.00085282 * f * rh * rh - 0.00000199 * f * f * rh * rh;
  }
  return ((hi - 32) * 5) / 9;
}

export function comfortFromDewPoint(dp: number): { label: string; tone: 'good' | 'warn' | 'bad' | 'info' } {
  if (dp < 10) return { label: 'Dry', tone: 'info' };
  if (dp < 16) return { label: 'Comfortable', tone: 'good' };
  if (dp < 18) return { label: 'Slightly humid', tone: 'warn' };
  if (dp < 21) return { label: 'Humid', tone: 'warn' };
  return { label: 'Oppressive', tone: 'bad' };
}

export function signalQuality(rssi: number) {
  if (rssi >= -50) return { label: 'Excellent', bars: 4 };
  if (rssi >= -60) return { label: 'Good', bars: 3 };
  if (rssi >= -70) return { label: 'Fair', bars: 2 };
  return { label: 'Weak', bars: 1 };
}
