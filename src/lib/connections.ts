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
  device: { id: string; hardwareId: string; name: string; type: DeviceType; location: string; zone: string; status: string; lastSeenAt: string | null };
}

export const CONNECTIONS_KEY = ['mqtt-connections'] as const;
