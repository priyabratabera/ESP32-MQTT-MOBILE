import { Check, ShieldCheck } from 'lucide-react-native';
import { useState } from 'react';
import { Text, View } from 'react-native';
import { api } from '@/lib/api';
import { timeAgo } from '@/lib/format';
import { C, MONO } from '@/lib/theme';
import type { Alert } from '@/lib/types';
import { Button, EmptyState, SeverityBadge, Skeleton, s } from './ui';

export default function AlertList({ alerts, onChange }: { alerts?: Alert[]; onChange?: () => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function ack(id: string) {
    setBusy(id);
    setError(null);
    try {
      await api(`alerts/${id}/acknowledge`, { method: 'PATCH' });
      onChange?.();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  if (!alerts) {
    return (
      <View style={{ padding: 16, gap: 10 }}>
        {[0, 1, 2].map((i) => <Skeleton key={i} height={56} />)}
      </View>
    );
  }
  if (!alerts.length) return <EmptyState icon={ShieldCheck} title="No active alerts" text="All devices are operating within configured thresholds." />;

  return (
    <View>
      {error && <Text style={{ color: C.badSoft, fontSize: 12, paddingHorizontal: 16, paddingTop: 10 }}>{error}</Text>}
      {alerts.map((a, i) => (
        <View key={a.id} style={[{ flexDirection: 'row', alignItems: 'flex-start', gap: 12, paddingHorizontal: 16, paddingVertical: 14 }, i < alerts.length - 1 && s.divider]}>
          <View style={{ flex: 1, minWidth: 0 }}>
            <View style={[s.row, { flexWrap: 'wrap' }]}>
              <SeverityBadge severity={a.severity} />
              <Text style={{ fontSize: 11, color: C.faint }}>{timeAgo(a.createdAt)}</Text>
              {a.device && <Text style={{ fontFamily: MONO, fontSize: 11, color: C.faint }}>{a.device.hardwareId}</Text>}
            </View>
            <Text style={{ marginTop: 6, fontSize: 14, color: C.text }}>{a.message}</Text>
            {a.value !== null && (
              <Text style={{ marginTop: 2, fontSize: 12, color: C.faint }}>
                Reading {a.value} · threshold {a.threshold}{a.device?.zone ? ` · ${a.device.zone}` : ''}
              </Text>
            )}
            {a.acknowledged && (
              <Text style={{ marginTop: 4, fontSize: 11, color: 'rgba(52,211,153,0.8)' }}>
                Acknowledged by {a.acknowledgedBy} · {timeAgo(a.acknowledgedAt)}
              </Text>
            )}
          </View>
          {!a.acknowledged && <Button title="Ack" variant="ghost" small icon={Check} loading={busy === a.id} onPress={() => ack(a.id)} />}
        </View>
      ))}
    </View>
  );
}
