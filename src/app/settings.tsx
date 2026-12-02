import { useQuery } from '@tanstack/react-query';
import { Database, HardDrive, KeyRound, Server, SlidersHorizontal, UserRound } from 'lucide-react-native';
import { ScrollView, Text, View } from 'react-native';
import Screen from '@/components/Screen';
import { Card, CardHeader, KV, Pill, Skeleton, s } from '@/components/ui';
import { api, usePoll } from '@/lib/api';
import { timeAgo } from '@/lib/format';
import { storageUsage } from '@/lib/direct/store';
import { useSession } from '@/lib/session';
import { C, MONO } from '@/lib/theme';
import type { User } from '@/lib/types';
import { useNow } from '@/lib/time';

interface Health { status: string; database: string; dbLatencyMs: number; uptimeSec: number }
interface Rule { metric: string; label: string; unit: string; warn: number; crit: number; direction: 'above' | 'below' }

function uptime(sec: number) {
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60);
  return h ? `${h}h ${m}m` : `${m}m ${sec % 60}s`;
}

export default function SettingsScreen() {
  const { server, direct } = useSession();
  const me = useQuery({ queryKey: ['me'], queryFn: () => api<User>('auth/me') });
  const health = usePoll<Health>('health', 10000);
  const rules = usePoll<Rule[]>('alerts/rules', 0);
  const user = me.data;

  const curl = `curl -X POST ${server || 'http://<api-host>:4000'}/api/v1/telemetry/ingest \\
  -H "Content-Type: application/json" \\
  -H "X-Device-Key: $INGEST_API_KEY" \\
  -d '{"hardwareId":"ESP32-0001","temperature":24.6,"humidity":48.2,"rssi":-61,"batteryLevel":88}'`;

  return (
    <Screen onRefresh={() => Promise.all([me.refetch(), health.refresh(), rules.refresh()])}>
      <Card>
        <CardHeader title="Profile" icon={UserRound} />
        {user ? (
          <>
            <KV k="Full name" v={user.fullName} />
            <KV k="Username" v={user.username} mono />
            <KV k="Email" v={user.email || '—'} />
            <KV k="Role" v={<Pill tone="info">{user.role}</Pill>} />
            <KV k="Last sign-in" v={timeAgo(user.lastLoginAt)} last />
          </>
        ) : (
          <View style={{ padding: 16, gap: 8 }}><Skeleton height={28} /><Skeleton height={28} /><Skeleton height={28} /></View>
        )}
      </Card>

      <Card>
        <CardHeader title="Platform health" icon={Server} right={health.data ? <Pill tone={health.data.status === 'ok' ? 'good' : 'warn'}>{health.data.status === 'ok' ? 'Operational' : 'Degraded'}</Pill> : undefined} />
        <KV k="API server" v={direct ? 'None (direct MQTT mode)' : server} mono={!direct} />
        <KV k="API uptime" v={health.data ? uptime(health.data.uptimeSec) : '—'} />
        <KV
          k="Database"
          v={
            <View style={s.row}>
              <Database size={13} color={C.muted} />
              <Text style={s.kvVal}>PostgreSQL · {health.data?.database ?? '—'}</Text>
            </View>
          }
        />
        <KV k="DB round-trip" v={health.data ? `${health.data.dbLatencyMs} ms` : '—'} />
        <KV k="Last checked" v={health.updatedAt?.toLocaleTimeString() ?? '—'} last />
      </Card>

      {direct && <StorageCard />}

      <Card>
        <CardHeader title="Alert thresholds" icon={SlidersHorizontal} />
        <View style={[s.kv, s.divider, { paddingVertical: 8 }]}>
          <Text style={[s.label, { flex: 1 }]}>Metric</Text>
          <Text style={[s.label, { width: 80, textAlign: 'right' }]}>Warning</Text>
          <Text style={[s.label, { width: 80, textAlign: 'right' }]}>Critical</Text>
        </View>
        {rules.data?.map((r, i) => (
          <View key={r.metric} style={[s.kv, i < rules.data!.length - 1 && s.divider]}>
            <View style={{ flex: 1 }}>
              <Text style={{ fontSize: 14, color: C.text }}>{r.label}</Text>
              <Text style={{ fontSize: 11, color: C.faint }}>{r.direction}</Text>
            </View>
            <Text style={{ width: 80, textAlign: 'right', fontFamily: MONO, fontSize: 12, color: C.warnSoft }}>{r.warn} {r.unit}</Text>
            <Text style={{ width: 80, textAlign: 'right', fontFamily: MONO, fontSize: 12, color: C.badSoft }}>{r.crit} {r.unit}</Text>
          </View>
        ))}
      </Card>

      <Card>
        <CardHeader title="Device ingest API" icon={KeyRound} />
        <View style={{ padding: 16, gap: 12 }}>
          <Text style={{ fontSize: 13, lineHeight: 19, color: C.muted }}>
            ESP32 firmware posts JSON readings to the ingest endpoint, authenticated with the shared <Text style={{ fontFamily: MONO, color: C.text }}>X-Device-Key</Text> header
            (the <Text style={{ fontFamily: MONO, color: C.text }}>INGEST_API_KEY</Text> value in the API’s environment).
          </Text>
          <ScrollView horizontal style={{ borderRadius: 8, borderWidth: 1, borderColor: 'rgba(255,255,255,0.06)', backgroundColor: C.bg }}>
            <Text selectable style={{ padding: 12, fontFamily: MONO, fontSize: 11, lineHeight: 17, color: C.textDim }}>{curl}</Text>
          </ScrollView>
        </View>
      </Card>
    </Screen>
  );
}

const mb = (b: number) => (b < 1024 * 1024 ? `${(b / 1024).toFixed(1)} KB` : `${(b / 1024 / 1024).toFixed(2)} MB`);

/** How much of the 2 MB on-phone budget direct mode is using (as of the last save, every ~15 s). */
function StorageCard() {
  useNow(5000);
  const u = storageUsage();
  const pct = Math.min(100, (u.bytes / u.limit) * 100);
  return (
    <Card>
      <CardHeader title="On-phone storage" icon={HardDrive} right={<Pill tone={pct >= 95 ? 'warn' : 'good'}>{pct.toFixed(0)}%</Pill>} />
      <View style={{ paddingHorizontal: 16, paddingTop: 12, gap: 6 }}>
        <View style={{ height: 8, borderRadius: 4, backgroundColor: C.fill, overflow: 'hidden' }}>
          <View style={{ width: `${pct}%`, height: 8, backgroundColor: pct >= 95 ? C.warn : C.brand }} />
        </View>
        <Text style={{ fontSize: 12, color: C.faint }}>
          Readings, alerts and device info are kept on this phone up to {mb(u.limit)}. When it’s full, the oldest readings are deleted to make room.
        </Text>
      </View>
      <KV k="Used" v={`${mb(u.bytes)} of ${mb(u.limit)}`} mono />
      <KV k="Readings stored" v={u.readings.toLocaleString()} mono />
      <KV k="Oldest reading" v={u.oldest ? new Date(u.oldest).toLocaleString() : '—'} />
      <KV k="Deleted to free space" v={u.pruned ? `${u.pruned.toLocaleString()} this session` : 'None yet'} last />
    </Card>
  );
}
