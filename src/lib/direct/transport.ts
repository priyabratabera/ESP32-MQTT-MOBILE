/**
 * MQTT transport for direct mode (phone ↔ broker, no SensorOps server).
 *
 * - ws:// and wss:// use MQTT.js over the platform WebSocket (works everywhere, including Expo Go).
 * - mqtt:// and mqtts:// need a raw TCP/TLS socket, which React Native only has through a native
 *   module (react-native-tcp-socket). That module is registered at startup by ./native.ts when it is
 *   present, i.e. in an installed build of the app; Expo Go doesn't include it.
 *
 * This file has no React Native imports so it can be exercised from Node.
 */

import { connect as mqttConnect, MqttClient, type IClientOptions } from 'mqtt/dist/mqtt.esm';

export interface BrokerSettings {
  protocol: 'mqtt' | 'mqtts' | 'ws' | 'wss';
  host: string;
  port: number;
  path?: string | null;
  clientId: string;
  username?: string | null;
  password?: string | null;
  rejectUnauthorized: boolean;
  mqttVersion: '3.1' | '3.1.1' | '5.0';
  connectTimeoutSec: number;
  keepAliveSec: number;
  autoReconnect: boolean;
  reconnectPeriodMs: number;
}

/** The subset of a Node-style socket the adapter needs (react-native-tcp-socket and Node's tls both fit). */
export interface RawSocket {
  on(event: string, fn: (...args: any[]) => void): unknown;
  write(data: any, encoding?: any, cb?: (err?: Error) => void): unknown;
  end(): unknown;
  destroy(): unknown;
}
export type TcpFactory = (o: { host: string; port: number; tls: boolean; rejectUnauthorized: boolean; timeoutMs: number }, onConnect: () => void) => RawSocket;

let tcpFactory: TcpFactory | null = null;
export const setTcpFactory = (f: TcpFactory | null) => {
  tcpFactory = f;
};
/** True when mqtt:// and mqtts:// can be used on this build. */
export const tcpAvailable = () => !!tcpFactory;

export const TCP_UNAVAILABLE =
  'mqtt:// and mqtts:// need the installed SensorOps app (a development or release build), not Expo Go. Use ws:// or wss:// here, or install the app build.';

/* ------------------------------------------------------------------ */
/*  Minimal duplex stream over a raw socket                             */
/* ------------------------------------------------------------------ */

type Listener = ((...args: any[]) => void) & { orig?: (...args: any[]) => void };

class Emitter {
  private ls: Record<string, Listener[]> = {};
  on(e: string, f: Listener) {
    (this.ls[e] ??= []).push(f);
    return this;
  }
  addListener(e: string, f: Listener) {
    return this.on(e, f);
  }
  once(e: string, f: Listener) {
    const w: Listener = (...a) => {
      this.removeListener(e, w);
      f(...a);
    };
    w.orig = f;
    return this.on(e, w);
  }
  removeListener(e: string, f: Listener) {
    this.ls[e] = (this.ls[e] ?? []).filter((x) => x !== f && x.orig !== f);
    return this;
  }
  off(e: string, f: Listener) {
    return this.removeListener(e, f);
  }
  removeAllListeners(e?: string) {
    if (e) delete this.ls[e];
    else this.ls = {};
    return this;
  }
  emit(e: string, ...a: any[]) {
    const list = [...(this.ls[e] ?? [])];
    list.forEach((f) => f(...a));
    return list.length > 0;
  }
  listenerCount(e: string) {
    return (this.ls[e] ?? []).length;
  }
  setMaxListeners() {
    return this;
  }
}

/**
 * Wraps a raw socket in the stream interface MQTT.js uses (pipe/write/end/destroy + events).
 * Writes issued before the socket finishes connecting (MQTT.js sends CONNECT immediately) are queued.
 */
export function socketStream(factory: TcpFactory, o: Parameters<TcpFactory>[0]) {
  const s = new Emitter() as Emitter & Record<string, any>;
  let connected = false;
  const queue: Array<[unknown, ((err?: Error) => void) | undefined]> = [];
  s.writable = true;
  s.destroyed = false;
  s.writableCorked = 0;
  s.uncork = () => {};

  const sock = factory(o, () => {
    connected = true;
    for (const [chunk, cb] of queue.splice(0)) sock.write(chunk, undefined, cb);
    s.emit('connect');
  });
  sock.on('data', (d: unknown) => s.emit('data', d));
  sock.on('end', () => s.emit('end'));
  sock.on('error', (e: Error) => s.emit('error', e));
  sock.on('close', () => {
    if (s.destroyed) return;
    s.destroyed = true;
    s.writable = false;
    // Let MQTT.js finish parsing the last data (e.g. a CONNACK refusal) before it sees the close.
    setTimeout(() => s.emit('close'), 50);
  });

  s.write = (chunk: unknown, enc?: unknown, cb?: (err?: Error) => void) => {
    const done = typeof enc === 'function' ? (enc as (err?: Error) => void) : cb;
    if (!connected) queue.push([chunk, done]);
    else sock.write(chunk, undefined, done);
    return true;
  };
  s.end = () => {
    s.writable = false;
    sock.end();
    return s;
  };
  s.destroy = (err?: Error) => {
    if (s.destroyed) return s;
    s.destroyed = true;
    s.writable = false;
    sock.destroy();
    if (err) s.emit('error', err);
    s.emit('close');
    return s;
  };
  s.pipe = (dest: { write: (c: unknown) => unknown }) => {
    s.on('data', (c) => dest.write(c));
    return dest;
  };
  return s;
}

/* ------------------------------------------------------------------ */
/*  Connect / test                                                      */
/* ------------------------------------------------------------------ */

function clientOptions(b: BrokerSettings): IClientOptions {
  const v = b.mqttVersion === '5.0' ? 5 : b.mqttVersion === '3.1' ? 3 : 4;
  return {
    clientId: b.clientId,
    username: b.username || undefined,
    password: b.password || undefined,
    protocolVersion: v,
    ...(v === 3 ? { protocolId: 'MQIsdp' } : {}),
    keepalive: b.keepAliveSec,
    connectTimeout: b.connectTimeoutSec * 1000,
    reconnectPeriod: b.autoReconnect ? b.reconnectPeriodMs : 0,
    clean: true,
    resubscribe: true,
    rejectUnauthorized: b.rejectUnauthorized,
  };
}

export function brokerUrl(b: Pick<BrokerSettings, 'protocol' | 'host' | 'port' | 'path'>) {
  const ws = b.protocol === 'ws' || b.protocol === 'wss';
  return `${b.protocol}://${b.host}:${b.port}${ws ? b.path || '/mqtt' : ''}`;
}

/** Opens an MQTT client for the given broker. Throws if the transport isn't available on this build. */
export function connectBroker(b: BrokerSettings): MqttClient {
  const opts = clientOptions(b);
  if (b.protocol === 'ws' || b.protocol === 'wss') return mqttConnect(brokerUrl(b), opts);
  const factory = tcpFactory;
  if (!factory) throw new Error(TCP_UNAVAILABLE);
  const target = { host: b.host, port: b.port, tls: b.protocol === 'mqtts', rejectUnauthorized: b.rejectUnauthorized, timeoutMs: b.connectTimeoutSec * 1000 };
  return new MqttClient(() => socketStream(factory, target) as any, { ...opts, protocol: b.protocol, host: b.host, port: b.port });
}

/** One-off connection check used by "Test connection". */
export function testBroker(b: BrokerSettings): Promise<{ ok: boolean; latencyMs: number; error?: string }> {
  const started = Date.now();
  return new Promise((resolve) => {
    let client: MqttClient;
    try {
      client = connectBroker({ ...b, autoReconnect: false, clientId: `${b.clientId}-test-${Math.random().toString(16).slice(2, 6)}` });
    } catch (e) {
      return resolve({ ok: false, latencyMs: 0, error: (e as Error).message });
    }
    let settled = false;
    const finish = (r: { ok: boolean; error?: string }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      client.end(true);
      resolve({ ...r, latencyMs: Date.now() - started });
    };
    const timer = setTimeout(() => finish({ ok: false, error: `No answer from ${brokerUrl(b)} within ${b.connectTimeoutSec + 2} s` }), (b.connectTimeoutSec + 2) * 1000);
    client.on('connect', () => finish({ ok: true }));
    client.on('error', (e) => finish({ ok: false, error: e.message }));
    // A refusal arrives as 'error' just before 'close'; give it a moment to win.
    client.on('close', () => setTimeout(() => finish({ ok: false, error: `Connection to ${brokerUrl(b)} closed` }), 300));
  });
}
