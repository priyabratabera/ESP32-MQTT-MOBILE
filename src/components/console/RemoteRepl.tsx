import AsyncStorage from '@react-native-async-storage/async-storage';
import { useMutation, useQuery } from '@tanstack/react-query';
import { CornerDownLeft, History, Trash2, Wifi } from 'lucide-react-native';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, Text, TextInput, View, type ScrollViewInstance } from 'react-native';
import { Card, Pill } from '@/components/ui';
import { api } from '@/lib/api';
import { CONNECTIONS_KEY, commandTemplate, type ConnectionRecord } from '@/lib/connections';
import { useDeviceFeed } from '@/lib/device-feed';
import { C, MONO } from '@/lib/theme';

interface ExecResult { messageId: number; topic: string; roundTripMs: number; ok: boolean; output: string; result: string | null; error: string | null; ms: number | null }
interface Entry { id: number; device: string; code: string; at: Date; pending: boolean; res?: ExecResult; fail?: string }

/** Commands understood by the C++ firmware's remote console (main/remote_console.cpp). */
export const SNIPPETS: { label: string; code: string }[] = [
  { label: 'Help', code: 'help' },
  { label: 'Read sensor', code: 'sensor.read_data()' },
  { label: 'Sensor error', code: 'sensor.last_error' },
  { label: 'Wi-Fi info', code: 'wifi.get_network_info()' },
  { label: 'Signal (dBm)', code: 'wifi.get_signal_strength()' },
  { label: 'IP address', code: 'wifi.get_ip()' },
  { label: 'Location', code: 'location.get_location()' },
  { label: 'Free memory', code: 'gc.mem_free()' },
  { label: 'Uptime (s)', code: 'uptime' },
  { label: 'Power state', code: 'commands.power_on' },
];

export const HISTORY_KEY = 'so.replHistory';
const DEVICE_KEY = 'so.replDevice';

export async function loadHistory(): Promise<string[]> {
  try {
    const v = await AsyncStorage.getItem(HISTORY_KEY);
    const list = v ? JSON.parse(v) : [];
    return Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}
export function saveHistory(list: string[]) {
  AsyncStorage.setItem(HISTORY_KEY, JSON.stringify(list)).catch(() => {});
}

export function Chip({ label, onPress, disabled, active }: { label: string; onPress: () => void; disabled?: boolean; active?: boolean }) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      style={({ pressed }) => ({
        borderRadius: 6, borderWidth: 1, paddingHorizontal: 9, paddingVertical: 6,
        borderColor: active ? 'rgba(45,212,191,0.5)' : 'rgba(255,255,255,0.1)',
        backgroundColor: active ? 'rgba(20,184,166,0.12)' : pressed ? 'rgba(255,255,255,0.06)' : 'rgba(255,255,255,0.03)',
        opacity: disabled ? 0.4 : 1,
      })}
    >
      <Text style={{ fontFamily: MONO, fontSize: 11.5, color: active ? C.brandSoft : C.textDim }}>{label}</Text>
    </Pressable>
  );
}

/**
 * Remote console over MQTT: the command typed here is published to the device's command topic as
 * {"command":"EXEC","code":…}; the C++ firmware's remote console runs it and replies on <base>/repl.
 * Server mode: POST /devices/:id/exec. Direct mode: the phone publishes and waits for the reply itself.
 */
export default function RemoteRepl() {
  const [device, setDevice] = useState('');
  const [code, setCode] = useState('');
  const [entries, setEntries] = useState<Entry[]>([]);
  const [history, setHistory] = useState<string[]>([]);
  const [showHistory, setShowHistory] = useState(false);
  const seq = useRef(0);
  const scroll = useRef<ScrollViewInstance>(null);

  const conns = useQuery({ queryKey: CONNECTIONS_KEY, queryFn: () => api<ConnectionRecord[]>('mqtt/connections'), refetchInterval: 10_000 });
  const links = useDeviceFeed((st) => st.links);

  useEffect(() => {
    void loadHistory().then(setHistory);
  }, []);
  useEffect(() => {
    if (device || !conns.data?.length) return;
    const list = conns.data;
    AsyncStorage.getItem(DEVICE_KEY)
      .catch(() => null)
      .then((saved) => setDevice(list.some((c) => c.device.hardwareId === saved) ? saved! : list[0].device.hardwareId));
  }, [conns.data, device]);

  const link = Object.values(links).find((l) => l.deviceId === device);
  const ready = !!device && !!link?.canCommand;
  const conn = conns.data?.find((c) => c.device.hardwareId === device);
  const statusLabel = ready ? 'Broker connected · ready' : !link ? 'No connection' : link.state === 'connected' ? 'No command topic set' : `Broker ${link.state}`;

  const run = useMutation({
    mutationFn: (v: { device: string; code: string }) =>
      api<ExecResult>(`devices/${encodeURIComponent(v.device)}/exec`, { method: 'POST', body: JSON.stringify({ code: v.code, timeoutMs: 15000 }) }),
  });
  const busy = entries.some((e) => e.pending);

  const send = (raw: string) => {
    const text = raw.replace(/\r\n/g, '\n').trimEnd();
    if (!text || !ready) return;
    const id = ++seq.current;
    setEntries((e) => [...e, { id, device, code: text, at: new Date(), pending: true }].slice(-200));
    const next = [text, ...history.filter((h) => h !== text)].slice(0, 50);
    setHistory(next);
    saveHistory(next);
    AsyncStorage.setItem(DEVICE_KEY, device).catch(() => {});
    setCode('');
    setShowHistory(false);
    run.mutate(
      { device, code: text },
      {
        onSuccess: (res) => setEntries((e) => e.map((x) => (x.id === id ? { ...x, pending: false, res } : x))),
        onError: (err) => setEntries((e) => e.map((x) => (x.id === id ? { ...x, pending: false, fail: (err as Error).message } : x))),
      },
    );
  };

  return (
    <View style={{ gap: 16 }}>
      <Card style={{ padding: 16, gap: 10 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <Wifi size={14} color={C.brandSoft} />
          <Text style={{ fontSize: 12, fontWeight: '500', color: C.textDim }}>Device</Text>
          <View style={{ marginLeft: 'auto' }}>
            <Pill tone={ready ? 'good' : link?.state === 'connected' ? 'warn' : 'muted'}>{statusLabel}</Pill>
          </View>
        </View>
        {conns.data?.length ? (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {conns.data.map((c) => (
              <Chip key={c.id} label={`${c.device.name} (${c.device.hardwareId})`} active={c.device.hardwareId === device} onPress={() => setDevice(c.device.hardwareId)} />
            ))}
          </View>
        ) : (
          <Text style={{ fontSize: 13, color: C.muted }}>{conns.isLoading ? 'Loading devices…' : 'No devices yet — add one in Device setup.'}</Text>
        )}
        {conn && !commandTemplate(conn) && (
          <Text style={{ fontSize: 12, color: C.warnSoft }}>This device has no command topic. Set one in Device setup (e.g. smartsense/{'{device_id}'}/commands) to send commands.</Text>
        )}
        <Text style={{ fontSize: 12, lineHeight: 18, color: C.faint }}>
          Commands are published to the device’s command topic as <Text style={{ fontFamily: MONO, color: C.textDim }}>{'{"command":"EXEC","code":"…"}'}</Text>. The
          ESP32’s C++ firmware runs them in its remote console and replies on <Text style={{ fontFamily: MONO, color: C.textDim }}>…/repl</Text>. It understands a fixed
          set of commands (not Python): send <Text style={{ fontFamily: MONO, color: C.textDim }}>help</Text> for the list.
        </Text>
      </Card>

      <Card>
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 14, paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: 'rgba(255,255,255,0.06)' }}>
          <Text style={{ fontSize: 12, fontWeight: '500', color: C.textDim }}>Session · {device || '—'}</Text>
          <Pressable onPress={() => setEntries([])} disabled={!entries.length} hitSlop={8} style={{ flexDirection: 'row', alignItems: 'center', gap: 4, opacity: entries.length ? 1 : 0.4 }}>
            <Trash2 size={13} color={C.muted} />
            <Text style={{ fontSize: 12, color: C.muted }}>Clear</Text>
          </Pressable>
        </View>

        <ScrollView
          ref={scroll}
          style={{ height: 360, backgroundColor: C.bg }}
          contentContainerStyle={{ padding: 12 }}
          onContentSizeChange={() => scroll.current?.scrollToEnd({ animated: true })}
          nestedScrollEnabled
          accessibilityLabel="Remote REPL output"
        >
          {entries.length === 0 && <Text style={{ fontFamily: MONO, fontSize: 12.5, color: C.faint }}>Send a console command below (try help) — it runs on the device and the result appears here.</Text>}
          {entries.map((e) => (
            <View key={e.id} style={{ marginBottom: 12 }}>
              <View style={{ flexDirection: 'row', gap: 6 }}>
                <Text style={{ fontFamily: MONO, fontSize: 12.5, color: C.brand }}>&gt;&gt;&gt;</Text>
                <Text selectable style={{ flex: 1, fontFamily: MONO, fontSize: 12.5, color: C.text }}>{e.code}</Text>
              </View>
              {e.pending && (
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 4 }}>
                  <ActivityIndicator size="small" color={C.faint} />
                  <Text style={{ fontFamily: MONO, fontSize: 12, color: C.faint }}>waiting for {e.device}…</Text>
                </View>
              )}
              {e.res && (
                <>
                  {!!e.res.output && <Text selectable style={{ marginTop: 2, fontFamily: MONO, fontSize: 12.5, color: C.textDim }}>{e.res.output.replace(/\n$/, '')}</Text>}
                  {e.res.result !== null && <Text selectable style={{ marginTop: 2, fontFamily: MONO, fontSize: 12.5, color: C.goodSoft }}>{e.res.result}</Text>}
                  {!!e.res.error && <Text selectable style={{ marginTop: 2, fontFamily: MONO, fontSize: 12.5, color: C.badSoft }}>{e.res.error.replace(/\n$/, '')}</Text>}
                  <Text style={{ marginTop: 2, fontSize: 10.5, color: '#475569' }}>
                    {e.at.toLocaleTimeString()} · ran in {e.res.ms ?? '?'} ms on device · round trip {e.res.roundTripMs} ms · message {e.res.messageId}
                  </Text>
                </>
              )}
              {!!e.fail && <Text selectable style={{ marginTop: 2, fontSize: 12.5, color: C.warnSoft }}>{e.fail}</Text>}
            </View>
          ))}
        </ScrollView>

        <View style={{ padding: 12, gap: 10, borderTopWidth: 1, borderTopColor: 'rgba(255,255,255,0.06)' }}>
          <View style={{ flexDirection: 'row', gap: 8, alignItems: 'flex-start' }}>
            <TextInput
              value={code}
              onChangeText={setCode}
              editable={ready}
              multiline
              placeholder={ready ? 'Console command, e.g. sensor.read_data()  ·  help for the list' : 'The device’s broker connection must be up to send commands'}
              placeholderTextColor={C.faint}
              autoCapitalize="none"
              autoCorrect={false}
              spellCheck={false}
              accessibilityLabel="Console command"
              style={{
                flex: 1, minHeight: 44, maxHeight: 160, borderRadius: 10, borderWidth: 1, borderColor: C.borderStrong, backgroundColor: C.bg,
                paddingHorizontal: 12, paddingVertical: 10, color: C.text, fontFamily: MONO, fontSize: 13, opacity: ready ? 1 : 0.6,
              }}
            />
            <Pressable
              onPress={() => send(code)}
              disabled={!ready || !code.trim() || busy}
              accessibilityRole="button"
              accessibilityLabel="Run"
              style={({ pressed }) => ({
                height: 44, paddingHorizontal: 14, borderRadius: 10, flexDirection: 'row', alignItems: 'center', gap: 6,
                backgroundColor: C.brand, opacity: !ready || !code.trim() || busy ? 0.45 : pressed ? 0.85 : 1,
              })}
            >
              {busy ? <ActivityIndicator size="small" color={C.bg} /> : <CornerDownLeft size={16} color={C.bg} />}
              <Text style={{ fontWeight: '600', color: C.bg }}>Run</Text>
            </Pressable>
          </View>

          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
            {SNIPPETS.map((s) => <Chip key={s.label} label={s.label} disabled={!ready || busy} onPress={() => send(s.code)} />)}
            <Chip label="↑ History" disabled={!history.length} active={showHistory} onPress={() => setShowHistory((v) => !v)} />
          </View>
          {showHistory && <HistoryList items={history} onPick={(h) => (setCode(h), setShowHistory(false))} />}
          <Text style={{ fontSize: 11, lineHeight: 16, color: C.faint }}>
            Use the Restart device button on the dashboard to reboot (it asks for confirmation). Replies time out after 15 s.
          </Text>
        </View>
      </Card>
    </View>
  );
}

export function HistoryList({ items, onPick }: { items: string[]; onPick: (code: string) => void }) {
  return (
    <View style={{ borderRadius: 8, borderWidth: 1, borderColor: C.border, backgroundColor: C.bg }}>
      {items.slice(0, 15).map((h, i) => (
        <Pressable key={h} onPress={() => onPick(h)} style={({ pressed }) => [{ flexDirection: 'row', gap: 8, alignItems: 'center', paddingHorizontal: 10, paddingVertical: 8 }, i > 0 && { borderTopWidth: 1, borderTopColor: C.border }, pressed && { backgroundColor: 'rgba(255,255,255,0.04)' }]}>
          <History size={12} color={C.faint} />
          <Text numberOfLines={1} style={{ flex: 1, fontFamily: MONO, fontSize: 12, color: C.textDim }}>{h}</Text>
        </Pressable>
      ))}
    </View>
  );
}
