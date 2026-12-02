import { CircleCheck, Info, OctagonAlert, TriangleAlert } from 'lucide-react-native';
import { useMemo, useState } from 'react';
import { Text, View } from 'react-native';
import AlertList from '@/components/AlertList';
import Screen from '@/components/Screen';
import { Card, ErrorBanner, Segmented, Skeleton, s, type IconType } from '@/components/ui';
import { usePoll } from '@/lib/api';
import { C } from '@/lib/theme';
import type { Alert, Severity } from '@/lib/types';

type View_ = 'active' | 'all';

function StatTile({ label, value, icon: Icon, color, bg, hint, loading }: { label: string; value: number; icon: IconType; color: string; bg: string; hint: string; loading: boolean }) {
  return (
    <Card style={{ flexBasis: '47%', flexGrow: 1, padding: 14 }}>
      <View style={[s.row, { justifyContent: 'space-between' }]}>
        <Text style={{ fontSize: 12, color: C.muted }}>{label}</Text>
        <View style={{ borderRadius: 8, padding: 6, backgroundColor: bg }}>
          <Icon size={14} color={color} />
        </View>
      </View>
      {loading ? <Skeleton height={28} style={{ marginTop: 8, width: 48 }} /> : <Text style={{ marginTop: 6, fontSize: 26, fontWeight: '600', color: C.textStrong }}>{value}</Text>}
      <Text style={{ marginTop: 2, fontSize: 11, color: C.faint }}>{hint}</Text>
    </Card>
  );
}

export default function AlertsScreen() {
  const [view, setView] = useState<View_>('active');
  const [severity, setSeverity] = useState<'any' | Severity>('any');
  const { data, error, refresh } = usePoll<Alert[]>(`alerts?status=${view}&limit=200`, 5000);
  const active = usePoll<Alert[]>('alerts?status=active&limit=500', 5000);

  const filtered = useMemo(() => data?.filter((a) => severity === 'any' || a.severity === severity), [data, severity]);
  const c = useMemo(() => {
    const out = { critical: 0, warning: 0, info: 0 };
    active.data?.forEach((a) => out[a.severity]++);
    return out;
  }, [active.data]);
  const reload = () => Promise.all([refresh(), active.refresh()]);

  return (
    <Screen onRefresh={reload}>
      <Text style={s.sub}>Threshold breaches and device events across the fleet.</Text>
      <ErrorBanner error={error} onRetry={refresh} />

      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
        <StatTile label="Open alerts" icon={TriangleAlert} color={C.warnSoft} bg="rgba(245,158,11,0.1)" value={active.data?.length ?? 0} loading={!active.data} hint="Awaiting acknowledgement" />
        <StatTile label="Critical" icon={OctagonAlert} color={C.badSoft} bg="rgba(244,63,94,0.1)" value={c.critical} loading={!active.data} hint="Immediate action required" />
        <StatTile label="Warning" icon={TriangleAlert} color={C.warnSoft} bg="rgba(245,158,11,0.1)" value={c.warning} loading={!active.data} hint="Investigate soon" />
        <StatTile label="Informational" icon={Info} color={C.brandSoft} bg="rgba(20,184,166,0.1)" value={c.info} loading={!active.data} hint="No action needed" />
      </View>

      <Card>
        <View style={{ padding: 12, gap: 8, borderBottomWidth: 1, borderBottomColor: C.border }}>
          <Segmented value={view} onChange={setView} options={[{ value: 'active', label: 'Open' }, { value: 'all', label: 'History' }]} />
          <Segmented
            value={severity}
            onChange={setSeverity}
            options={[{ value: 'any', label: 'All' }, { value: 'critical', label: 'Critical' }, { value: 'warning', label: 'Warning' }, { value: 'info', label: 'Info' }]}
          />
          <View style={[s.row, { gap: 6 }]}>
            <CircleCheck size={13} color={C.good} />
            <Text style={{ fontSize: 11.5, color: C.faint }}>Acknowledging records your username and time</Text>
          </View>
        </View>
        <AlertList alerts={filtered} onChange={() => void reload()} />
      </Card>
    </Screen>
  );
}
