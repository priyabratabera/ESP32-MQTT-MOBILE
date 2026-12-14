import type { DeviceType } from './types';

export interface ConnectionRecord {
  id: string;
  name: string;
  protocol: 'mqtt' | 'mqtts' | 'ws' | 'wss';
  host: string;
  port: number;
  path: string;
  clientId: string;
  username: string | null;
  hasPassword: boolean;
  rejectUnauthorized: boolean;
  certificateMode: 'ca_signed' | 'self_signed';
  caCert: string | null;
  alpn: string | null;
  mqttVersion: '3.1' | '3.1.1' | '5.0';
  connectTimeoutSec: number;
  keepAliveSec: number;
  autoReconnect: boolean;
  reconnectPeriodMs: number;
  topics: string[];
  qos: 0 | 1 | 2;
  commandTopic: string | null;
  enabled: boolean;
  lastConnectedAt: string | null;
  lastError: string | null;
  device: {
    id: string; hardwareId: string; name: string; type: DeviceType; location: string; zone: string; status: string; lastSeenAt: string | null;
    /** SENSOR LED mode benchmarks (direct mode keeps them here; the server keeps them on the device record). */
    benchmarkTemperature?: number | null;
    benchmarkHumidity?: number | null;
  };
}

export const CONNECTIONS_KEY = ['mqtt-connections'] as const;

/**
 * Command topic template, like the SensorOps server's `commandTemplate`: the configured one, else a
 * subscribed topic ending in /commands (e.g. smartsense/ESP32-001/commands). On the phone we also
 * derive it from a wildcard subscription: "smartsense/ESP32-001/#" → "smartsense/ESP32-001/commands".
 */
export function commandTemplate(conn: Pick<ConnectionRecord, 'commandTopic' | 'topics'>): string | null {
  const configured = conn.commandTopic?.trim();
  if (configured) return configured;
  const topics = conn.topics.map((t) => t.trim()).filter(Boolean);
  const explicit = topics.find((t) => /\/commands?$/.test(t) && !/[#+]/.test(t));
  if (explicit) return explicit;
  // "smartsense/+/#" → "smartsense/{device_id}/commands" (one + level stands for the device id)
  const base = topics
    .map((t) => t.match(/^(.+)\/#$/)?.[1])
    .map((b) => (b && (b.match(/(^|\/)\+(?=\/|$)/g) ?? []).length === 1 && !b.includes('#') && !/[^/]\+|\+[^/]/.test(b) ? b.replace('+', '{device_id}') : b))
    .find((b) => b && !/[#+]/.test(b));
  return base ? `${base}/commands` : null;
}
