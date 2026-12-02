import { Radio } from 'lucide-react-native';
import { useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { MetricChart } from '@/components/charts';
import Screen from '@/components/Screen';
import { Card, CardHeader, ErrorBanner, Segmented, s } from '@/components/ui';
import { usePoll } from '@/lib/api';
import { fmt, fmtInt, timeAgo } from '@/lib/format';
import { SERIES } from '@/lib/palette';
import { C, MONO } from '@/lib/theme';
import type { Device, Range, Reading, SeriesPoint } from '@/lib/types';

const CHARTS = [
  { metric: 'temperature' as const, label: 'Temperature', unit: '°C', color: SERIES.orange, digits: 1 },
  { metric: 'humidity' as const, label: 'Relative humidity', unit: '%', color: SERIES.blue, digits: 1 },
  { metric: 'co2' as const, label: 'CO₂ concentration', unit: 'ppm', color: SERIES.aqua, digits: 0 },
  { metric: 'pressure' as const, label: 'Barometric pressure', unit: 'hPa', color: SERIES.violet, digits: 1 },
];

export default function AnalyticsScreen() {
  const [range, setRange] = useState<Range>('24h');
  const [deviceId, setDeviceId] = useState('');
  const devices = usePoll<Device[]>('devices', 0);
  const series = usePoll<SeriesPoint[]>(`telemetry/series?range=${range}${deviceId ? `&deviceId=${deviceId}` : ''}`, 15000);
  const feed = usePoll<Reading[]>('telemetry/latest?limit=30', 3000);

  const samples = series.data?.reduce((n, p) => n + p.samples, 0) ?? 0;

  return (
    <Screen onRefresh={() => Promise.all([series.refresh(), feed.refresh(), devices.refresh()])}>
      <Text style={s.sub}>{fmtInt(samples)} samples aggregated over the last {range}</Text>

      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
        {[{ id: '', name: 'All devices' }, ...(devices.data ?? [])].map((d) => (
          <Pressable
            key={d.id || 'all'}
            onPress={() => setDeviceId(d.id)}
            style={{ paddingHorizontal: 12, paddingVertical: 7, borderRadius: 999, borderWidth: 1, borderColor: d.id === deviceId ? 'rgba(45,212,191,0.5)' : C.border, backgroundColor: d.id === deviceId ? 'rgba(20,184,166,0.12)' : C.fill }}
          >
            <Text style={{ fontSize: 12, color: d.id === deviceId ? C.brandSoft : C.muted }}>{d.name}</Text>
          </Pressable>
        ))}
      </ScrollView>
      <Segmented value={range} options={['1h', '6h', '24h', '7d'] as const} onChange={setRange} />
      <ErrorBanner error={series.error} onRetry={series.refresh} />

      {CHARTS.map((c) => (
        <Card key={c.metric}>
          <CardHeader title={c.label} subtitle={`Average per interval · ${c.unit}`} />
          <View style={{ paddingHorizontal: 12, paddingBottom: 12 }}>
            <MetricChart data={series.data} {...c} range={range} height={190} />
          </View>
        </Card>
      ))}

      <Card>
        <CardHeader title="Live ingest stream" icon={Radio} iconColor={C.good} subtitle="Latest 30 messages received from devices · refreshes every 3s" />
        {feed.data?.length ? (
          feed.data.map((r, i) => (
            <View key={r.id} style={[{ paddingHorizontal: 16, paddingVertical: 10, gap: 4 }, i < feed.data!.length - 1 && s.divider]}>
              <View style={s.row}>
                <Text style={{ flex: 1, fontSize: 13, color: C.text }} numberOfLines={1}>
                  {r.deviceName} <Text style={{ fontFamily: MONO, fontSize: 11, color: C.faint }}>{r.hardwareId}</Text>
                </Text>
                <Text style={{ fontFamily: MONO, fontSize: 11, color: C.muted }}>
                  {new Date(r.recordedAt).toLocaleTimeString()} · {timeAgo(r.recordedAt)}
                </Text>
              </View>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 14, rowGap: 2 }}>
                {[
                  ['Temp', r.temperature !== null ? `${fmt(r.temperature)} °C` : null],
                  ['RH', r.humidity !== null ? `${fmt(r.humidity)} %` : null],
                  ['CO₂', r.co2 !== null ? `${fmtInt(r.co2)} ppm` : null],
                  ['Power', r.powerW !== null ? `${fmtInt(r.powerW)} W` : null],
                  ['RSSI', r.rssi !== null ? `${r.rssi}` : null],
                ]
                  .filter(([, v]) => v !== null)
                  .map(([k, v]) => (
                    <Text key={k} style={{ fontFamily: MONO, fontSize: 12, color: C.textDim }}>
                      <Text style={{ color: C.faint }}>{k} </Text>{v}
                    </Text>
                  ))}
              </View>
            </View>
          ))
        ) : (
          <Text style={{ padding: 16, fontSize: 12, color: C.faint }}>{feed.data ? 'No readings yet.' : 'Loading…'}</Text>
        )}
      </Card>
    </Screen>
  );
}
