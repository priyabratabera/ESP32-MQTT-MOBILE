import { useQuery } from '@tanstack/react-query';
import { CornerDownLeft, Play, RefreshCw, RotateCcw, Square, SquareTerminal, Usb, Zap } from 'lucide-react-native';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, Text, TextInput, View, type ScrollViewInstance } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { io, type Socket } from 'socket.io-client';
import { Banner, Button, Card, Pill } from '@/components/ui';
import { api } from '@/lib/api';
import { useSession } from '@/lib/session';
import { C, MONO, type Tone } from '@/lib/theme';
import { Chip, HistoryList, loadHistory, saveHistory } from './RemoteRepl';

const DEFAULT_PORT = '/dev/cu.usbserial-0001';
const PORT_KEY = 'so.serialPort';
const MAX_SCROLLBACK = 60_000;

type ConsoleState = 'idle' | 'starting' | 'running' | 'exited';
interface ConsoleStatus { state: ConsoleState; port: string | null; command: string | null; startedBy: string | null; startedAt: string | null; exitCode: number | null; error: string | null }
interface SerialPortInfo { port: string; description: string }

const SNIPPETS: { label: string; code: string }[] = [
  { label: 'help()', code: 'help()' },
  { label: 'Firmware', code: 'import os; os.uname()' },
  { label: 'Files', code: 'import os; os.listdir()' },
  { label: 'Free memory', code: 'import gc; gc.collect(); gc.mem_free()' },
  { label: 'CPU MHz', code: 'import machine; machine.freq() // 1_000_000' },
  { label: 'Wi-Fi config', code: 'import network; network.WLAN(network.STA_IF).ifconfig()' },
  { label: 'Unique ID', code: 'import machine, binascii; binascii.hexlify(machine.unique_id())' },
];

const STATE_UI: Record<ConsoleState | 'offline', { label: string; tone: Tone }> = {
  offline: { label: 'Not connected to API', tone: 'muted' },
  idle: { label: 'Closed', tone: 'muted' },
  starting: { label: 'Connecting…', tone: 'warn' },
  running: { label: 'REPL open', tone: 'good' },
  exited: { label: 'Exited', tone: 'bad' },
};

/** Terminal output → plain text: drop ANSI escape codes, apply backspaces, normalise line endings. */
function appendTerminal(buffer: string, chunk: string) {
  // eslint-disable-next-line no-control-regex
  const clean = chunk.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\x1b[()][A-Za-z0-9]/g, '').replace(/\r\n/g, '\n').replace(/\r(?!\n)/g, '');
  let out = buffer;
  for (const part of clean.split(/(\x08)/)) {
    if (part === '\x08') out = out.slice(0, -1);
    else out += part;
  }
  return out.length > MAX_SCROLLBACK ? out.slice(-MAX_SCROLLBACK) : out;
}

/**
 * USB serial REPL: the SensorOps API runs `mpremote connect <port> repl` on its host (where the ESP32
 * is plugged in) and streams it over Socket.IO /serial. Needs the API server, so not in direct mode.
 */
export default function UsbConsole() {
  const { server, direct } = useSession();
  const sock = useRef<Socket | null>(null);
  const scroll = useRef<ScrollViewInstance>(null);
  const [connected, setConnected] = useState(false);
  const [status, setStatus] = useState<ConsoleStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [port, setPort] = useState(DEFAULT_PORT);
  const [output, setOutput] = useState('');
  const [instruction, setInstruction] = useState('');
  const [history, setHistory] = useState<string[]>([]);
  const [showHistory, setShowHistory] = useState(false);
  const running = status?.state === 'running' || status?.state === 'starting';

  useEffect(() => {
    AsyncStorage.getItem(PORT_KEY).then((p) => p && setPort(p)).catch(() => {});
    void loadHistory().then(setHistory);
  }, []);

  const ports = useQuery({ queryKey: ['serial-ports'], queryFn: () => api<SerialPortInfo[]>('serial/ports'), enabled: !direct });

  useEffect(() => {
    if (direct || !server) return;
    const s = io(`${server}/serial`, {
      transports: ['websocket'],
      auth: (cb) => {
        api<{ ticket: string }>('auth/socket-ticket', { method: 'POST' })
          .then((r) => cb({ token: r.ticket }))
          .catch(() => cb({ token: '' }));
      },
    });
    sock.current = s;
    s.on('connect', () => setConnected(true));
    s.on('disconnect', () => setConnected(false));
    s.on('connect_error', (e) => setError(`Can't reach the API console: ${e.message}`));
    s.on('auth_error', (e: { message: string }) => setError(e.message));
    s.on('snapshot', (snap: { status: ConsoleStatus; scrollback: string }) => {
      setStatus(snap.status);
      setOutput(snap.scrollback ? appendTerminal('', snap.scrollback) : '');
      if (snap.status.port) setPort(snap.status.port);
    });
    s.on('status', (st: ConsoleStatus) => setStatus(st));
    s.on('output', (text: string) => setOutput((o) => appendTerminal(o, text)));
    return () => {
      s.disconnect();
      sock.current = null;
    };
  }, [server, direct]);

  const emit = useCallback((event: string, payload?: unknown) => {
    setError(null);
    sock.current?.emit(event, payload, (r: { ok: boolean; error?: string }) => !r.ok && setError(r.error ?? 'Request failed'));
  }, []);

  if (direct) {
    return (
      <Banner tone="info" icon={Usb}>
        The USB console runs <Text style={{ fontFamily: MONO }}>mpremote</Text> on the SensorOps API server, with the ESP32 plugged into that computer by USB. It isn’t
        available in direct MQTT mode (no server). Use “Over Wi-Fi (MQTT)” instead, or sign in to your SensorOps server.
      </Banner>
    );
  }

  const open = () => {
    AsyncStorage.setItem(PORT_KEY, port.trim()).catch(() => {});
    setOutput('');
    emit('open', { port: port.trim() });
  };

  /** Send a Python instruction. Multi-line code uses the REPL's paste mode (Ctrl-E … Ctrl-D). */
  const send = (code: string) => {
    const text = code.replace(/\r\n/g, '\n').trimEnd();
    if (!text) return;
    emit('input', text.includes('\n') ? `\x05${text.replace(/\n/g, '\r')}\x04` : `${text}\r`);
    const next = [text, ...history.filter((h) => h !== text)].slice(0, 50);
    setHistory(next);
    saveHistory(next);
    setInstruction('');
    setShowHistory(false);
  };

  const ui = STATE_UI[connected ? status?.state ?? 'idle' : 'offline'];
  const command = `mpremote connect ${port.trim() || DEFAULT_PORT} repl`;

  return (
    <View style={{ gap: 16 }}>
      <Card style={{ padding: 16, gap: 10 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Text style={{ flex: 1, fontSize: 12, lineHeight: 17, color: C.muted }}>
            Runs <Text style={{ fontFamily: MONO, color: C.textDim }}>mpremote</Text> on the API host — the ESP32 must be plugged into that computer by USB.
          </Text>
          <Pill tone={ui.tone} pulse={ui.tone === 'good'}>{ui.label}</Pill>
        </View>

        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <Usb size={14} color={C.brandSoft} />
          <Text style={{ fontSize: 12, fontWeight: '500', color: C.textDim }}>Serial port</Text>
        </View>
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <TextInput
            value={port}
            onChangeText={setPort}
            editable={!running}
            autoCapitalize="none"
            autoCorrect={false}
            accessibilityLabel="Serial port"
            style={{ flex: 1, height: 44, borderRadius: 10, borderWidth: 1, borderColor: C.borderStrong, backgroundColor: C.bg, paddingHorizontal: 12, color: C.text, fontFamily: MONO, fontSize: 13 }}
          />
          <Pressable
            onPress={() => ports.refetch()}
            disabled={ports.isFetching}
            accessibilityRole="button"
            accessibilityLabel="Rescan serial ports"
            style={{ width: 44, height: 44, borderRadius: 10, borderWidth: 1, borderColor: C.borderStrong, alignItems: 'center', justifyContent: 'center', opacity: ports.isFetching ? 0.5 : 1 }}
          >
            <RefreshCw size={16} color={C.textDim} />
          </Pressable>
        </View>
        {!!ports.data?.length && !running && (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
            {ports.data.map((p) => <Chip key={p.port} label={p.port} active={p.port === port.trim()} onPress={() => setPort(p.port)} />)}
          </View>
        )}
        <Text style={{ fontSize: 11.5, color: C.faint }}>
          {ports.data
            ? ports.data.length
              ? `Detected: ${ports.data.map((p) => `${p.port}${p.description ? ` (${p.description})` : ''}`).join(', ')}`
              : 'No USB serial device detected on the API host — plug the ESP32 in and rescan.'
            : ports.isError
              ? `Could not scan ports: ${(ports.error as Error).message}`
              : 'Scanning ports…'}
        </Text>
        <Text style={{ fontSize: 11.5, color: C.faint }}>
          Command: <Text style={{ fontFamily: MONO, color: C.textDim }}>{command}</Text>
        </Text>

        {running ? (
          <Button title="Disconnect" icon={Square} variant="danger" onPress={() => emit('close')} />
        ) : (
          <Button title="Connect REPL" icon={Play} onPress={open} disabled={!connected || !port.trim()} />
        )}
        {(error || status?.error) && <Text style={{ fontSize: 12, color: C.badSoft }}>{error ?? status?.error}</Text>}
        {status?.startedBy && running && (
          <Text style={{ fontSize: 11, color: C.faint }}>Session opened by {status.startedBy} · shared with every admin viewing it · closes 1 min after the last viewer leaves</Text>
        )}
      </Card>

      <Card>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8, paddingHorizontal: 14, paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: 'rgba(255,255,255,0.06)' }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <SquareTerminal size={15} color={C.brandSoft} />
            <Text style={{ fontSize: 12, fontWeight: '500', color: C.textDim }}>REPL</Text>
            {status?.port ? <Text style={{ fontFamily: MONO, fontSize: 11, color: C.faint }}>{status.port}</Text> : null}
          </View>
          <View style={{ flexDirection: 'row', gap: 6 }}>
            <SmallAction icon={Zap} label="Ctrl-C" disabled={!running} onPress={() => emit('input', '\x03')} a11y="Interrupt: stop the running program and get a prompt" />
            <SmallAction icon={RotateCcw} label="Ctrl-D" disabled={!running} onPress={() => emit('input', '\x04')} a11y="Soft reset: re-runs boot.py and main.py" />
            <SmallAction label="Clear" onPress={() => setOutput('')} a11y="Clear the terminal" />
          </View>
        </View>

        <ScrollView
          ref={scroll}
          style={{ height: 380, backgroundColor: C.bg }}
          contentContainerStyle={{ padding: 10 }}
          onContentSizeChange={() => scroll.current?.scrollToEnd({ animated: false })}
          nestedScrollEnabled
          accessibilityLabel="MicroPython REPL terminal"
        >
          <Text selectable style={{ fontFamily: MONO, fontSize: 12, lineHeight: 16, color: '#e2e8f0' }}>
            {output || (running ? '' : 'Connect the REPL to see the ESP32’s output here.')}
          </Text>
        </ScrollView>

        <View style={{ padding: 12, gap: 10, borderTopWidth: 1, borderTopColor: 'rgba(255,255,255,0.06)' }}>
          <View style={{ flexDirection: 'row', gap: 8, alignItems: 'flex-start' }}>
            <TextInput
              value={instruction}
              onChangeText={setInstruction}
              editable={running}
              multiline
              placeholder={running ? 'Type a Python instruction, e.g. print("hello")' : 'Connect the REPL to send instructions'}
              placeholderTextColor={C.faint}
              autoCapitalize="none"
              autoCorrect={false}
              spellCheck={false}
              accessibilityLabel="Instruction to send"
              style={{
                flex: 1, minHeight: 44, maxHeight: 160, borderRadius: 10, borderWidth: 1, borderColor: C.borderStrong, backgroundColor: C.bg,
                paddingHorizontal: 12, paddingVertical: 10, color: C.text, fontFamily: MONO, fontSize: 13, opacity: running ? 1 : 0.6,
              }}
            />
            <Pressable
              onPress={() => send(instruction)}
              disabled={!running || !instruction.trim()}
              accessibilityRole="button"
              accessibilityLabel="Send"
              style={({ pressed }) => ({
                height: 44, paddingHorizontal: 14, borderRadius: 10, flexDirection: 'row', alignItems: 'center', gap: 6,
                backgroundColor: C.brand, opacity: !running || !instruction.trim() ? 0.45 : pressed ? 0.85 : 1,
              })}
            >
              <CornerDownLeft size={16} color={C.bg} />
              <Text style={{ fontWeight: '600', color: C.bg }}>Send</Text>
            </Pressable>
          </View>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
            {SNIPPETS.map((s) => <Chip key={s.label} label={s.label} disabled={!running} onPress={() => send(s.code)} />)}
            <Chip label="↑ History" disabled={!history.length} active={showHistory} onPress={() => setShowHistory((v) => !v)} />
          </View>
          {showHistory && <HistoryList items={history} onPick={(h) => (setInstruction(h), setShowHistory(false))} />}
          <Text style={{ fontSize: 11, lineHeight: 16, color: C.faint }}>
            The ESP32 must be plugged into the computer running the API, with MicroPython firmware. Close Thonny / Arduino serial monitor first — a serial port can only be open in one program.
          </Text>
        </View>
      </Card>
    </View>
  );
}

function SmallAction({ icon: Icon, label, onPress, disabled, a11y }: { icon?: typeof Zap; label: string; onPress: () => void; disabled?: boolean; a11y: string }) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={a11y}
      hitSlop={4}
      style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 4, borderRadius: 6, borderWidth: 1, borderColor: C.border, paddingHorizontal: 8, paddingVertical: 5, opacity: disabled ? 0.4 : pressed ? 0.7 : 1 })}
    >
      {Icon && <Icon size={12} color={C.textDim} />}
      <Text style={{ fontSize: 11.5, color: C.textDim }}>{label}</Text>
    </Pressable>
  );
}
