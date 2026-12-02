import { Stack, useLocalSearchParams } from 'expo-router';
import { MapPin } from 'lucide-react-native';
import { useState } from 'react';
import { Text, View } from 'react-native';
import { MetricChart } from '@/components/charts';
import Screen from '@/components/Screen';
import { Battery, Card, ErrorBanner, KV, Label, Segmented, SignalBars, Skeleton, StatusBadge, s } from '@/components/ui';
import { usePoll } from '@/lib/api';
import { METRICS, metricsFor, primaryReading, type MetricKey } from '@/lib/devices';
import { fmt, timeAgo, TYPE_LABEL } from '@/lib/format';
import { C, MONO } from '@/lib/theme';
import type { Device, Range, SeriesPoint } from '@/lib/types';

export default function DeviceDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const devices = usePoll<Device[]>('devices', 5000);
  const device = devices.data?.find((d) => d.id === id);

  return (
    <>
      <Stack.Screen options={{ title: device?.name ?? 'Device' }} />
      {device ? (
        <Detail device={device} onRefresh={devices.refresh} />
      ) : (
        <Screen>
          <ErrorBanner error={devices.error ?? (devices.data ? new Error('This device no longer exists.') : undefined)} onRetry={devices.refresh} />
          {!devices.data && <Skeleton height={200} />}
        </Screen>
      )}
    </>
  );
}

function Detail({ device, onRefresh }: { device: Device; onRefresh: () => unknown }) {
  const [range, setRange] = useState<Range>('6h');
  const options = metricsFor(device);
  const [metric, setMetric] = useState<MetricKey>(options[0]);
  const series = usePoll<SeriesPoint[]>(`telemetry/series?range=${range}&deviceId=${device.id}`, 10000);
  const m = METRICS[metric];

  return (
    <Screen onRefresh={() => Promise.all([onRefresh(), series.refresh()])}>
      <View style={{ gap: 6 }}>
        <View style={[s.row, { flexWrap: 'wrap' }]}>
          <Text style={{ fontSize: 20, fontWeight: '600', color: C.textStrong }}>{device.name}</Text>
          <StatusBadge status={device.status} />
        </View>
        <View style={[s.row, { gap: 6 }]}>
          <MapPin size={13} color={C.muted} />
          <Text style={{ fontSize: 13, color: C.muted }}>{device.location || '—'}</Text>
        </View>
      </View>

      <View style={{ flexDirection: 'row', gap: 10 }}>
        {[
          ['Current', primaryReading(device)],
          ['Humidity', device.latest ? `${fmt(device.latest.humidity)} %` : '—'],
          ['Pressure', device.latest ? `${fmt(device.latest.pressure, 0)} hPa` : '—'],
        ].map(([k, v]) => (
          <View key={k} style={{ flex: 1, borderRadius: 12, borderWidth: 1, borderColor: 'rgba(255,255,255,0.06)', backgroundColor: C.surface, padding: 12 }}>
            <Label>{k}</Label>
            <Text style={{ marginTop: 4, fontFamily: MONO, fontSize: 14, fontWeight: '600', color: C.text }} numberOfLines={1} adjustsFontSizeToFit>{v}</Text>
          </View>
        ))}
      </View>

      <Card>
        <View style={{ padding: 12, gap: 8, borderBottomWidth: 1, borderBottomColor: C.border }}>
          <Segmented value={metric} options={options.map((k) => ({ value: k, label: METRICS[k].label }))} onChange={setMetric} />
          <Segmented value={range} options={['1h', '6h', '24h', '7d'] as const} onChange={setRange} />
        </View>
        <View style={{ paddingHorizontal: 12, paddingBottom: 12 }}>
          <ErrorBanner error={series.error} onRetry={series.refresh} />
          <MetricChart data={series.data} metric={metric} label={m.label} unit={m.unit} color={m.color} range={range} height={220} digits={m.digits} />
        </View>
      </Card>

      <Card>
        <KV k="Hardware ID" v={device.hardwareId} mono />
        <KV k="Type" v={TYPE_LABEL[device.type]} />
        <KV k="Zone" v={device.zone} />
        <KV k="Firmware" v={`v${device.firmwareVersion}`} mono />
        <KV k="IP address" v={device.ipAddress ?? '—'} mono />
        <KV k="MAC address" v={device.macAddress ?? '—'} mono />
        <KV k="Signal" v={<SignalBars rssi={device.rssi} />} />
        <KV k="Battery" v={<Battery level={device.batteryLevel} />} />
        <KV k="Last seen" v={timeAgo(device.lastSeenAt)} last />
      </Card>
    </Screen>
  );
}
