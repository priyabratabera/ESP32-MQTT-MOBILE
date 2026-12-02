import { File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { fmt, fmtInt } from './format';
import { SERIES } from './palette';
import type { Device } from './types';

export const METRICS = {
  temperature: { label: 'Temperature', unit: '°C', color: SERIES.orange, digits: 1 },
  humidity: { label: 'Humidity', unit: '%', color: SERIES.blue, digits: 1 },
  co2: { label: 'CO₂', unit: 'ppm', color: SERIES.aqua, digits: 0 },
  power: { label: 'Power', unit: 'kW', color: SERIES.violet, digits: 2 },
} as const;
export type MetricKey = keyof typeof METRICS;

export function metricsFor(d: Device): MetricKey[] {
  if (d.type === 'air_quality') return ['co2', 'temperature', 'humidity'];
  if (d.type === 'power') return ['power', 'temperature'];
  return ['temperature', 'humidity'];
}

export function primaryReading(d: Device) {
  const l = d.latest;
  if (!l) return '—';
  if (d.type === 'power' && l.powerW !== null) return `${fmt(l.powerW / 1000, 2)} kW`;
  if (d.type === 'air_quality' && l.co2 !== null) return `${fmtInt(l.co2)} ppm`;
  return `${fmt(l.temperature)} °C`;
}

/** Writes the device list to a CSV file in the cache and opens the system share sheet. */
export async function shareDevicesCsv(devices: Device[]) {
  const header = ['hardware_id', 'name', 'type', 'zone', 'location', 'status', 'temperature', 'humidity', 'co2', 'power_w', 'rssi', 'battery', 'firmware', 'ip', 'last_seen'];
  const rows = devices.map((d) => [
    d.hardwareId, d.name, d.type, d.zone, d.location, d.status,
    d.latest?.temperature ?? '', d.latest?.humidity ?? '', d.latest?.co2 ?? '', d.latest?.powerW ?? '',
    d.rssi ?? '', d.batteryLevel ?? '', d.firmwareVersion, d.ipAddress ?? '', d.lastSeenAt ?? '',
  ]);
  const csv = [header, ...rows].map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\n');
  const file = new File(Paths.cache, `devices-${new Date().toISOString().slice(0, 10)}.csv`);
  if (file.exists) file.delete();
  file.create();
  await file.write(csv);
  await Sharing.shareAsync(file.uri, { mimeType: 'text/csv', dialogTitle: 'Export devices', UTI: 'public.comma-separated-values-text' });
}
