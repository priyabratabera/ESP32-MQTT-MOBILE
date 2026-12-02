import { useNavigation, useRouter } from 'expo-router';
import { ChevronRight, Cpu, Search, Share2 } from 'lucide-react-native';
import { useLayoutEffect, useMemo, useState } from 'react';
import { Alert as RNAlert, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import Screen from '@/components/Screen';
import { Battery, Card, EmptyState, ErrorBanner, Segmented, SignalBars, Skeleton, StatusBadge, s } from '@/components/ui';
import { usePoll } from '@/lib/api';
import { primaryReading, shareDevicesCsv } from '@/lib/devices';
import { timeAgo, TYPE_LABEL } from '@/lib/format';
import { C, MONO } from '@/lib/theme';
import type { Device, DeviceStatus } from '@/lib/types';

type StatusFilter = 'all' | DeviceStatus;

export default function DevicesScreen() {
  const router = useRouter();
  const navigation = useNavigation();
  const { data, error, refresh } = usePoll<Device[]>('devices', 5000);
  const [q, setQ] = useState('');
  const [status, setStatus] = useState<StatusFilter>('all');
  const [zone, setZone] = useState('all');

  const zones = useMemo(() => Array.from(new Set(data?.map((d) => d.zone) ?? [])).sort(), [data]);
  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return data?.filter(
      (d) =>
        (status === 'all' || d.status === status) &&
        (zone === 'all' || d.zone === zone) &&
        (!needle || [d.name, d.hardwareId, d.location, d.zone].some((v) => v?.toLowerCase().includes(needle))),
    );
  }, [data, q, status, zone]);

  const counts = useMemo(() => {
    const c = { all: data?.length ?? 0, online: 0, warning: 0, offline: 0 };
    data?.forEach((d) => c[d.status]++);
    return c;
  }, [data]);

  useLayoutEffect(() => {
    navigation.setOptions({
      headerRight: () => (
        <Pressable
          onPress={() => filtered?.length && shareDevicesCsv(filtered).catch((e) => RNAlert.alert('Export failed', (e as Error).message))}
          disabled={!filtered?.length}
          hitSlop={10}
          style={{ marginRight: 16, opacity: filtered?.length ? 1 : 0.4 }}
          accessibilityLabel="Export CSV"
        >
          <Share2 size={20} color={C.textDim} />
        </Pressable>
      ),
    });
  }, [navigation, filtered]);

  return (
    <Screen onRefresh={refresh}>
      <Text style={s.sub}>Inventory and live state of every registered ESP32 node.</Text>
      <ErrorBanner error={error} onRetry={refresh} />

      <View style={{ justifyContent: 'center' }}>
        <View style={{ position: 'absolute', left: 12, zIndex: 1 }} pointerEvents="none">
          <Search size={16} color={C.faint} />
        </View>
        <TextInput
          style={[s.input, { paddingLeft: 38 }]}
          placeholder="Filter by name, ID, location…"
          placeholderTextColor={C.faint}
          value={q}
          onChangeText={setQ}
          autoCapitalize="none"
          autoCorrect={false}
          clearButtonMode="while-editing"
        />
      </View>

      <Segmented
        value={status}
        onChange={setStatus}
        options={(['all', 'online', 'warning', 'offline'] as const).map((v) => ({ value: v, label: `${v[0].toUpperCase()}${v.slice(1)} ${counts[v]}` }))}
      />

      {zones.length > 1 && (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
          {['all', ...zones].map((z) => (
            <Pressable
              key={z}
              onPress={() => setZone(z)}
              style={{ paddingHorizontal: 12, paddingVertical: 6, borderRadius: 999, borderWidth: 1, borderColor: z === zone ? 'rgba(45,212,191,0.5)' : C.border, backgroundColor: z === zone ? 'rgba(20,184,166,0.12)' : C.fill }}
            >
              <Text style={{ fontSize: 12, color: z === zone ? C.brandSoft : C.muted }}>{z === 'all' ? 'All zones' : z}</Text>
            </Pressable>
          ))}
        </ScrollView>
      )}

      <Text style={{ fontSize: 12, color: C.faint }}>{filtered?.length ?? 0} of {data?.length ?? 0} devices</Text>

      <Card>
        {!filtered ? (
          <View style={{ padding: 16, gap: 10 }}>{Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} height={52} />)}</View>
        ) : !filtered.length ? (
          <EmptyState icon={Cpu} title="No devices match" text="Try adjusting the search or filters." />
        ) : (
          filtered.map((d, i) => (
            <Pressable
              key={d.id}
              onPress={() => router.push({ pathname: '/devices/[id]', params: { id: d.id } })}
              style={({ pressed }) => [{ paddingHorizontal: 16, paddingVertical: 12, gap: 8 }, i < filtered.length - 1 && s.divider, pressed && { backgroundColor: 'rgba(255,255,255,0.03)' }]}
            >
              <View style={s.row}>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={{ fontSize: 15, fontWeight: '500', color: C.text }} numberOfLines={1}>{d.name}</Text>
                  <Text style={{ fontSize: 11.5, color: C.faint }} numberOfLines={1}>
                    <Text style={{ fontFamily: MONO }}>{d.hardwareId}</Text> · {TYPE_LABEL[d.type]} · {d.zone}
                  </Text>
                </View>
                <Text style={{ fontFamily: MONO, fontSize: 14, fontWeight: '600', color: C.text }}>{primaryReading(d)}</Text>
                <ChevronRight size={16} color={C.faint} />
              </View>
              <View style={[s.row, { gap: 14 }]}>
                <StatusBadge status={d.status} />
                <SignalBars rssi={d.rssi} />
                <Battery level={d.batteryLevel} />
                <Text style={{ marginLeft: 'auto', fontSize: 11, color: C.faint }}>{timeAgo(d.lastSeenAt)}</Text>
              </View>
            </Pressable>
          ))
        )}
      </Card>
    </Screen>
  );
}
