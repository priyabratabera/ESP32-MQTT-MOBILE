import { useQueryClient } from '@tanstack/react-query';
import { TriangleAlert, Wand2 } from 'lucide-react-native';
import { useState } from 'react';
import { Text, View } from 'react-native';
import { useShallow } from 'zustand/react/shallow';
import { api } from '@/lib/api';
import { mismatchedIds, useDeviceFeed, type LinkInfo } from '@/lib/device-feed';
import { C, MONO, TONE } from '@/lib/theme';
import { Button } from './ui';

/**
 * Warns when a connection receives payloads whose device_id differs from the registered Device ID,
 * and offers a one-tap fix. Renders nothing when everything matches.
 */
export default function IdMismatch({ link }: { link: LinkInfo | undefined }) {
  const ids = useDeviceFeed(useShallow((st) => mismatchedIds(st, link)));
  const qc = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (!link || !ids.length) return null;

  async function adopt(id: string) {
    setBusy(id);
    setError(null);
    try {
      await api(`mqtt/connections/${link!.connectionId}`, { method: 'PATCH', body: JSON.stringify({ deviceId: id }) });
      await qc.invalidateQueries({ queryKey: ['mqtt-connections'] });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  return (
    <View accessibilityRole="alert" style={{ gap: 10, borderRadius: 12, borderWidth: 1, borderColor: TONE.warn.border, backgroundColor: 'rgba(245,158,11,0.08)', padding: 14 }}>
      <View style={{ flexDirection: 'row', gap: 10 }}>
        <TriangleAlert size={18} color={C.warnSoft} />
        <View style={{ flex: 1 }}>
          <Text style={{ fontSize: 14, fontWeight: '500', color: '#fef3c7' }}>
            Device ID mismatch on <Text style={{ fontFamily: MONO }}>{link.name}</Text>
          </Text>
          <Text style={{ marginTop: 2, fontSize: 12, color: 'rgba(253,230,138,0.8)' }}>
            Messages are arriving with <Text style={{ fontFamily: MONO, color: '#fef3c7' }}>device_id: {ids.map((i) => `"${i}"`).join(', ')}</Text>, but this device is
            registered as <Text style={{ fontFamily: MONO, color: '#fef3c7' }}>{link.deviceId}</Text>, so they aren’t shown on its panels or stored.
          </Text>
          {error && <Text style={{ marginTop: 4, fontSize: 12, color: C.badSoft }}>{error}</Text>}
        </View>
      </View>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {ids.map((id) => (
          <Button key={id} title={`Use ${id}`} icon={Wand2} small loading={busy === id} disabled={!!busy} onPress={() => adopt(id)} style={{ backgroundColor: '#fbbf24' }} color={C.bg} />
        ))}
      </View>
    </View>
  );
}
