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
  | { device_id: string; command: 'led'; led: LedId; state: 'ON' | 'OFF' } // → POST /devices/:id/leds/:led/on|off → {"command":"LED",…}
  | { device_id: string; command: 'mode'; mode: LedMode }; // → POST /devices/:id/led-mode/:mode → {"command":"SET_MODE",…}

export interface CommandTransport {
  publish: (deviceId: string, command: DeviceCommand) => void | Promise<void>;
}

/* ------------------------------ State ------------------------------- */

export const LEDS = [
  { id: 'red', label: 'Red LED', color: '#f43f5e' },
  { id: 'green', label: 'Green LED', color: '#22c55e' },
  // Display only: on the board the LED on the firmware's "blue" channel is white and the one on its
  // "white" channel is blue, so the labels are swapped here. The ids (and the API/firmware) are unchanged.
  { id: 'blue', label: 'White LED', color: '#f1f5f9' },
  { id: 'white', label: 'Blue LED', color: '#3b82f6' },
] as const;
export type LedId = (typeof LEDS)[number]['id'];

/**
 * How the firmware drives the LEDs (reported in every heartbeat and LED ack as "mode"):
 * MANUAL = each LED follows its switch (default; all off after boot), AUTO = the chase loop,
 * SENSOR = reserved for sensor-driven lighting (no logic yet).
 */
export const LED_MODES = ['MANUAL', 'AUTO', 'SENSOR'] as const;
export type LedMode = (typeof LED_MODES)[number];

/**
 * SENSOR mode: which LED blinks when a reading is above / below its benchmark (firmware SENSOR_LED_*).
 * Ids are firmware channels: channel "white" is the physical blue LED and "blue" the physical white
 * one (see LEDS), so humidity above blinks the LED labelled Blue and below the one labelled White.
 */
export const SENSOR_LEDS: Record<'temperature' | 'humidity', { above: LedId; below: LedId }> = {
  temperature: { above: 'red', below: 'green' },
  humidity: { above: 'white', below: 'blue' },
};

export interface Benchmarks {
  temperature: number | null;
  humidity: number | null;
}

/** ABOVE / BELOW / EQUAL the benchmark, UNSET (no benchmark) or NO_DATA (no recent reading). */
export type BenchCompare = 'ABOVE' | 'BELOW' | 'EQUAL' | 'UNSET' | 'NO_DATA';

/** SENSOR mode as the device reports it. */
export interface SensorLeds {
  blink: LedId[];
  periodMs: number;
  temperature: BenchCompare;
  humidity: BenchCompare;
}

/** The firmware's AUTO-mode chase order ("chase.index" 0..3). */
export const CHASE_ORDER: readonly LedId[] = ['red', 'green', 'blue', 'white'];

/** Where the AUTO-mode chase was at a known moment (from the heartbeat), so it can be followed between heartbeats. */
export interface ChaseClock {
  index: number;
  stepMs: number;
  /** Local time (ms) when LED `index` lit. */
  startedAt: number;
}

/** The LED lit at `now`, extrapolated from the last report. */
export function chaseLedAt(c: ChaseClock, now: number): LedId {
  const steps = Math.max(0, Math.floor((now - c.startedAt) / c.stepMs));
  return CHASE_ORDER[(c.index + steps) % CHASE_ORDER.length];
}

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
  /** When the device last confirmed a RESTART command (it reboots right after). */
  restartAckAt?: number;
  /** Measured interval between the device's status messages (heartbeats), smoothed. */
  heartbeatMs?: number;
  /** LED mode as last reported by the device (undefined until the first heartbeat). */
  ledMode?: LedMode;
  /** Mode change in flight / its error. */
  ledModePending?: LedMode;
  ledModeError?: string;
  /** AUTO mode: the chase position last reported (undefined in other modes or on older firmware). */
  chase?: ChaseClock;
  /** Benchmarks the device is using (from its heartbeat / acks). */
  benchmarks?: Benchmarks;
  /** SENSOR mode: LEDs blinking now and why (undefined in other modes or on older firmware). */
  sensorLeds?: SensorLeds;
  /** The sensor is failing (from SENSOR_ERROR / SENSOR_POWER_CYCLED); cleared by SENSOR_RECOVERED or a reading. */
  sensorFault?: SensorFault;
}

export interface SensorFault {
  /** Error code (e.g. ETIMEDOUT) or event name (SENSOR_POWER_CYCLED). */
  code: string;
  detail?: string;
  sensor?: string;
  pin?: number;
  powerPin?: number;
  failures?: number;
  powerCycles?: number;
  since: number;
  at: number;
}

export interface LogEntry {
  seq: number;
  kind: 'telemetry' | 'status' | 'command' | 'sensor' | 'rejected';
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

/**
 * A device that loses power cannot say so: the broker only publishes its OFFLINE will after the MQTT
 * keepalive runs out (several seconds or more). So the dashboard also treats silence as offline: no
 * message for ~1.5 heartbeats (at least OFFLINE_MIN_MS) ⇒ OFFLINE. The heartbeat rate is measured, so a
 * device with a slower heartbeat doesn't flicker.
 */
export const OFFLINE_MIN_MS = 2000;
const DEFAULT_HEARTBEAT_MS = 3000;

export function offlineAfterMs(d: DeviceState) {
  return Math.max(OFFLINE_MIN_MS, (d.heartbeatMs ?? DEFAULT_HEARTBEAT_MS) * 1.5 + 500);
}

/** The device's status as shown: its last reported status, or OFFLINE once it has gone silent. */
export function liveStatus(d: DeviceState | undefined, now: number): string | undefined {
  if (!d?.status) return d?.status;
  const heard = Math.max(d.telemetryAt ?? 0, d.statusAt ?? 0);
  return heard && now - heard > offlineAfterMs(d) ? 'OFFLINE' : d.status;
}

function heartbeatEstimate(d: DeviceState, now: number) {
  const gap = d.statusAt ? now - d.statusAt : 0;
  if (gap < 300 || gap > 30_000) return d.heartbeatMs; // duplicates / reconnects aren't the heartbeat rate
  return d.heartbeatMs ? Math.round(d.heartbeatMs * 0.7 + gap * 0.3) : gap;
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
    leds: { red: { ...unknown }, green: { ...unknown }, blue: { ...unknown }, white: { ...unknown } },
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

/** Apply the "mode" + "leds" the firmware reports (heartbeat, LED / SET_MODE acks). Switches with a command in flight are left alone. */
function withLedReport(d: DeviceState, p: Record<string, unknown>, at: number, error?: string): DeviceState {
  const mode = typeof p.mode === 'string' && (LED_MODES as readonly string[]).includes(p.mode.toUpperCase()) ? (p.mode.toUpperCase() as LedMode) : undefined;
  const reported = p.leds && typeof p.leds === 'object' ? (p.leds as Record<string, unknown>) : undefined;
  if (!mode && !reported) return d;
  const leds = { ...d.leds };
  if (reported) {
    for (const { id } of LEDS) {
      const v = reported[id];
      if (typeof v === 'boolean' && !leds[id].pending) leds[id] = { state: v ? 'on' : 'off', pending: false, explicit: true, ...(error ? { error } : {}) };
    }
  }
  const c = p.chase && typeof p.chase === 'object' ? (p.chase as Record<string, unknown>) : undefined;
  const chase: ChaseClock | undefined =
    mode === 'AUTO' && c && isNum(c.index) && isNum(c.step_ms) && c.step_ms > 0 && isNum(c.elapsed_ms)
      ? { index: c.index, stepMs: c.step_ms, startedAt: at - c.elapsed_ms }
      : undefined;
  const b = p.benchmarks && typeof p.benchmarks === 'object' ? (p.benchmarks as Record<string, unknown>) : undefined;
  const benchmarks: Benchmarks | undefined = b
    ? { temperature: isNum(b.temperature) ? Math.round(b.temperature * 10) / 10 : null, humidity: isNum(b.humidity) ? Math.round(b.humidity * 10) / 10 : null } // firmware floats, e.g. 22.600000381
    : d.benchmarks;
  const sr = p.sensor && typeof p.sensor === 'object' ? (p.sensor as Record<string, unknown>) : undefined;
  const cmp = (v: unknown): BenchCompare => (v === 'ABOVE' || v === 'BELOW' || v === 'EQUAL' || v === 'UNSET' ? v : 'NO_DATA');
  const sensorLeds: SensorLeds | undefined =
    mode === 'SENSOR' && sr
      ? {
          blink: Array.isArray(sr.blink) ? (sr.blink.filter((x) => LEDS.some((l) => l.id === x)) as LedId[]) : [],
          periodMs: isNum(sr.period_ms) && sr.period_ms > 0 ? sr.period_ms : 500,
          temperature: cmp(sr.temperature),
          humidity: cmp(sr.humidity),
        }
      : undefined;
  return { ...d, leds, benchmarks, ...(mode && !d.ledModePending ? { ledMode: mode, chase, sensorLeds } : {}) };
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
      ...(!echo && cmd === 'RESTART' && !failed ? upsert(deviceId, (d) => ({ ...d, status: 'RESTARTING', statusAt: now, restartAckAt: now })) : {}),
      ...(!echo && (cmd === 'LED' || cmd === 'SET_MODE' || cmd === 'SET_BENCHMARKS')
        ? upsert(deviceId, (d) => {
            const next = withLedReport(d, p, now);
            if (!failed) return { ...next, ledModeError: undefined };
            const error = typeof p.error === 'string' ? p.error : 'Rejected by the device';
            return cmd === 'SET_MODE' ? { ...next, ledModeError: error } : next;
          })
        : {}),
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
        heartbeatMs: heartbeatEstimate(d, now),
        ...withLedReport(d, p, now),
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

  // Sensor health from the firmware's errors topic: {error, detail, failures} on a failed read,
  // {event: SENSOR_POWER_CYCLED, power_pin, power_cycles} after switching the sensor off and on,
  // {event: SENSOR_RECOVERED} when readings work again.
  if (typeof p.event === 'string' || typeof p.error === 'string') {
    const event = typeof p.event === 'string' ? p.event.toUpperCase() : null;
    const recovered = event === 'SENSOR_RECOVERED';
    const num = (k: string) => (isNum(p[k]) ? (p[k] as number) : undefined);
    const str = (k: string) => (typeof p[k] === 'string' ? (p[k] as string) : undefined);
    const note = recovered
      ? 'Sensor recovered'
      : event === 'SENSOR_POWER_CYCLED'
        ? `Sensor not responding: switched its power (GPIO ${num('power_pin') ?? '?'}) off and on · ${num('failures') ?? '?'} failed reads`
        : event
          ? `Device event ${event}`
          : `Sensor read failed: ${str('error')}${str('detail') ? ` (${str('detail')})` : ''}`;
    emit({
      ...S(),
      ...upsert(deviceId, (d) => {
        if (recovered) return { ...d, sensorFault: undefined };
        if (!event && !str('error')) return d;
        const prev = d.sensorFault;
        return {
          ...d,
          sensorFault: {
            code: event ?? str('error')!,
            detail: str('detail') ?? prev?.detail,
            sensor: str('sensor') ?? prev?.sensor,
            pin: num('pin') ?? prev?.pin,
            powerPin: num('power_pin') ?? prev?.powerPin,
            failures: num('failures') ?? prev?.failures,
            powerCycles: num('power_cycles') ?? prev?.powerCycles,
            since: prev?.since ?? now,
            at: now,
          },
        };
      }),
      log: log({ kind: recovered ? 'status' : 'sensor', topic, deviceId, payload, note }, receivedAt),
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
        sensorFault: undefined,
        // readings after a reboot mean it is back, even if the firmware sends no ONLINE status
        ...(d.status === 'RESTARTING' && now - (d.restartAckAt ?? 0) > 3000 ? { status: 'ONLINE', statusAt: now } : {}),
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
  if (command.command === 'mode') {
    if (!transport) return;
    const { mode } = command;
    emit({ ...S(), ...upsert(id, (d) => ({ ...d, ledModePending: mode, ledModeError: undefined })), log: log({ kind: 'command', topic: 'outgoing', deviceId: id, payload: command }) });
    try {
      await transport.publish(id, command);
      // the firmware turns every LED off on a mode change; AUTO then lights them in turn (next heartbeat shows it)
      const off: Switch = { state: 'off', pending: false, explicit: true };
      emit({ ...S(), ...upsert(id, (d) => ({ ...d, ledMode: mode, ledModePending: undefined, chase: undefined, sensorLeds: undefined, leds: { red: off, green: off, blue: off, white: off } })) });
    } catch (e) {
      emit({ ...S(), ...upsert(id, (d) => ({ ...d, ledModePending: undefined, ledModeError: (e as Error).message })) });
    }
    return;
  }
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
