export type DeviceStatus = 'online' | 'warning' | 'offline';
export type DeviceType = 'environmental' | 'air_quality' | 'power' | 'gateway';
export type Severity = 'critical' | 'warning' | 'info';
export type Range = '1h' | '6h' | '24h' | '7d';

export interface User {
  id: string;
  username: string;
  fullName: string;
  email?: string;
  role: string;
  lastLoginAt?: string | null;
}

export interface Device {
  id: string;
  hardwareId: string;
  name: string;
  type: DeviceType;
  location: string;
  zone: string;
  firmwareVersion: string;
  ipAddress?: string;
  macAddress?: string;
  status: DeviceStatus;
  batteryLevel: number | null;
  rssi: number | null;
  lastSeenAt: string | null;
  /** SENSOR LED mode benchmarks (null = not set). */
  benchmarkTemperature?: number | null;
  benchmarkHumidity?: number | null;
  latest: {
    temperature: number | null;
    humidity: number | null;
    pressure: number | null;
    co2: number | null;
    powerW: number | null;
    recordedAt: string;
  } | null;
}

export interface SeriesPoint {
  bucket: string;
  temperature: number | null;
  humidity: number | null;
  pressure: number | null;
  co2: number | null;
  power: number | null;
  samples: number;
}

export interface Alert {
  id: string;
  severity: Severity;
  metric: string;
  message: string;
  value: number | null;
  threshold: number | null;
  acknowledged: boolean;
  acknowledgedBy: string | null;
  acknowledgedAt: string | null;
  createdAt: string;
  device?: Pick<Device, 'id' | 'name' | 'hardwareId' | 'zone'>;
}

export interface Reading {
  id: string;
  temperature: number | null;
  humidity: number | null;
  pressure: number | null;
  co2: number | null;
  powerW: number | null;
  rssi: number | null;
  batteryLevel: number | null;
  recordedAt: string;
  deviceId: string;
  deviceName: string;
  hardwareId: string;
  zone: string;
}

export interface Summary {
  fleet: { total: number; online: number; warning: number; offline: number; avgBattery: number; avgRssi: number };
  environment: {
    temperature: number | null; temperaturePrev: number | null;
    humidity: number | null; humidityPrev: number | null;
    co2: number | null; co2Prev: number | null;
  };
  power: { totalKw: number };
  alerts: { critical: number; warning: number; info: number; total: number };
  throughput: { last24h: number; last1m: number; total: number };
  uptime24h: number;
  byZone: Array<{ zone: string; total: number; active: number }>;
  byType: Array<{ type: DeviceType; count: number }>;
  generatedAt: string;
}
