import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Stack, useRouter } from 'expo-router';
import { Lock, LockOpen, Pencil, PlugZap, Plus, Radio, Send, Server, Trash2, TriangleAlert } from 'lucide-react-native';
import { Alert, Pressable, Text, View } from 'react-native';
import IdMismatch from '@/components/IdMismatch';
import Screen from '@/components/Screen';
import { Banner, Button, Card, EmptyState, ErrorBanner, Label, Pill, Skeleton, Switch, s } from '@/components/ui';
import { api } from '@/lib/api';
import { CONNECTIONS_KEY, commandTemplate, type ConnectionRecord } from '@/lib/connections';
import { useDeviceFeed, type LinkState } from '@/lib/device-feed';
import { timeAgo } from '@/lib/format';
import { useSession } from '@/lib/session';
import { C, MONO, type Tone } from '@/lib/theme';

const STATE: Record<LinkState, { label: string; tone: Tone }> = {
  connected: { label: 'Connected', tone: 'good' },
  connecting: { label: 'Connecting', tone: 'warn' },
  reconnecting: { label: 'Reconnecting', tone: 'warn' },
  disconnected: { label: 'Disconnected', tone: 'bad' },
  error: { label: 'Error', tone: 'bad' },
  disabled: { label: 'Disabled', tone: 'muted' },
};

export default function DeviceSetupScreen() {
  const { direct } = useSession();
  const router = useRouter();
  const qc = useQueryClient();
  const links = useDeviceFeed((st) => st.links);

  const { data, error, isLoading, refetch } = useQuery({
    queryKey: CONNECTIONS_KEY,
    queryFn: () => api<ConnectionRecord[]>('mqtt/connections'),
    refetchInterval: 30_000,
  });

  const toggle = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) => api(`mqtt/connections/${id}/enabled/${enabled}`, { method: 'POST' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: CONNECTIONS_KEY }),
    onError: (e) => Alert.alert('Could not update', (e as Error).message),
  });
  const remove = useMutation({
    mutationFn: (id: string) => api(`mqtt/connections/${id}`, { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: CONNECTIONS_KEY }),
    onError: (e) => Alert.alert('Could not remove device', (e as Error).message),
  });

  const confirmRemove = (c: ConnectionRecord) =>
    Alert.alert(
      `Remove ${c.device.hardwareId}?`,
      'This disconnects from the broker and permanently deletes the device, its stored readings and alerts. Data on the MQTT broker is not affected.',
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Remove device', style: 'destructive', onPress: () => remove.mutate(c.id) },
      ],
    );

  const add = () => router.push('/setup/form');

  return (
    <>
      <Stack.Screen
        options={{
          headerRight: () => (
            <Pressable onPress={add} hitSlop={10} accessibilityLabel="Add device">
              <Plus size={22} color={C.brandSoft} />
            </Pressable>
          ),
        }}
      />
      <Screen onRefresh={refetch}>
        <Text style={s.sub}>
          Register ESP32 devices and the MQTT broker each one publishes to.{' '}
          {direct ? 'This phone connects, subscribes and streams data live. Devices stay saved until you remove them or uninstall the app.' : 'The backend connects, subscribes and streams data live.'}
        </Text>
        <ErrorBanner error={error as Error | null} onRetry={() => void refetch()} />

        {isLoading ? (
          <>
            <Skeleton height={220} />
            <Skeleton height={220} />
          </>
        ) : !data?.length ? (
          <Card style={{ paddingBottom: 24 }}>
            <EmptyState icon={PlugZap} title="No devices yet" text="Add your first device with its MQTT broker host, port, credentials and the topics it publishes to." />
            <Button title="Add device" icon={Plus} onPress={add} style={{ alignSelf: 'center' }} />
          </Card>
        ) : (
          data.map((c) => {
            const live = links[c.id];
            const state: LinkState = live?.state ?? (c.enabled ? 'connecting' : 'disabled');
            const st = STATE[state];
            const err = live?.error ?? (state === 'error' ? c.lastError : null);
            const tls = c.protocol === 'mqtts' || c.protocol === 'wss';
            return (
              <Card key={c.id}>
                <View style={[s.cardHeader, { alignItems: 'flex-start' }]}>
                  <View style={{ flex: 1, minWidth: 0, gap: 6 }}>
                    <View style={[s.row, { flexWrap: 'wrap' }]}>
                      <Text style={{ fontFamily: MONO, fontSize: 15, fontWeight: '600', color: C.textStrong }}>{c.device.hardwareId}</Text>
                      <Pill tone={st.tone} pulse={state === 'connected'}>{st.label}</Pill>
                    </View>
                    <Text style={{ fontSize: 13, color: C.muted }} numberOfLines={1}>
                      {c.device.name}{c.device.location ? ` · ${c.device.location}` : ''}
                    </Text>
                  </View>
                  <Switch
                    on={c.enabled}
                    pending={toggle.isPending && toggle.variables?.id === c.id}
                    onChange={(enabled) => toggle.mutate({ id: c.id, enabled })}
                    label={`${c.enabled ? 'Disable' : 'Enable'} ${c.device.hardwareId}`}
                  />
                </View>

                <View style={{ padding: 16, gap: 12 }}>
                  <View>
                    <View style={[s.row, { gap: 5 }]}><Server size={11} color={C.faint} /><Label>Broker · {c.name}</Label></View>
                    <View style={[s.row, { gap: 6, marginTop: 3 }]}>
                      {tls ? <Lock size={13} color={C.good} /> : <LockOpen size={13} color={C.warn} />}
                      <Text style={{ fontFamily: MONO, fontSize: 13, color: C.text, flexShrink: 1 }} numberOfLines={1}>
                        {c.protocol}://{c.host}:{c.port}{c.protocol.startsWith('ws') ? c.path : ''}
                      </Text>
                    </View>
                  </View>
                  <View style={{ flexDirection: 'row', gap: 16 }}>
                    <View style={{ flex: 1 }}>
                      <Label>Client ID</Label>
                      <Text style={{ marginTop: 3, fontFamily: MONO, fontSize: 12, color: C.textDim }} numberOfLines={1}>{c.clientId}</Text>
                    </View>
                    <View style={{ flex: 1 }}>
                      <Label>Auth · MQTT</Label>
                      <Text style={{ marginTop: 3, fontSize: 12, color: C.textDim }} numberOfLines={2}>
                        {c.username ? `${c.username} · ${c.hasPassword ? 'password set' : 'no password'}` : 'Anonymous'} · v{c.mqttVersion}
                      </Text>
                    </View>
                  </View>
                  <View>
                    <View style={[s.row, { gap: 5 }]}><Radio size={11} color={C.faint} /><Label>Subscribed · QoS {c.qos}</Label></View>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 5 }}>
                      {c.topics.map((t) => (
                        <Text key={t} style={{ fontFamily: MONO, fontSize: 11, color: C.text, backgroundColor: 'rgba(255,255,255,0.05)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.1)', borderRadius: 6, paddingHorizontal: 7, paddingVertical: 2, overflow: 'hidden' }}>{t}</Text>
                      ))}
                    </View>
                  </View>
                  <View>
                    <View style={[s.row, { gap: 5 }]}><Send size={11} color={C.faint} /><Label>Commands</Label></View>
                    <Text style={{ marginTop: 3, fontSize: 12, color: commandTemplate(c) ? C.textDim : C.faint, fontFamily: commandTemplate(c) ? MONO : undefined }}>
                      {commandTemplate(c) ? `${commandTemplate(c)}${c.commandTopic ? '' : ' (auto)'}` : 'Not configured (controls stay read-only)'}
                    </Text>
                  </View>

                  {live && <IdMismatch link={live} />}
                  {err && state !== 'connected' && <Banner tone="bad" icon={TriangleAlert}>{err}</Banner>}
                </View>

                <View style={[s.row, { justifyContent: 'space-between', borderTopWidth: 1, borderTopColor: C.border, paddingHorizontal: 16, paddingVertical: 10 }]}>
                  <Text style={{ fontSize: 12, color: C.faint, flex: 1 }}>{c.lastConnectedAt ? `Last connected ${timeAgo(c.lastConnectedAt)}` : 'Never connected'}</Text>
                  <Button title="Edit" icon={Pencil} variant="ghost" small onPress={() => router.push({ pathname: '/setup/form', params: { id: c.id } })} />
                  <Button title="Remove" icon={Trash2} variant="ghost" small color={C.badSoft} loading={remove.isPending && remove.variables === c.id} onPress={() => confirmRemove(c)} />
                </View>
              </Card>
            );
          })
        )}
      </Screen>
    </>
  );
}
