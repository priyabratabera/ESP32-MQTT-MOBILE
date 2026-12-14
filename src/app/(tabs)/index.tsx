import AsyncStorage from '@react-native-async-storage/async-storage';
import { useQuery } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import {
  Activity, CircleSlash, Cpu, Droplets, Gauge, Lightbulb, MapPin, Maximize2, Network, Power, Radio, Repeat, ScanLine, Server, Terminal, Thermometer, Wifi, X,
} from 'lucide-react-native';
import { useEffect, useMemo, useState } from 'react';
import { Animated, Easing, Pressable, ScrollView, Text, View, useWindowDimensions } from 'react-native';
import { ArcGauge, LedBulb, PowerControl, Sparkline } from '@/components/charts';
import { ChartCard, CombinedRealtimeChart, FullScreen, NeonBar, RealtimeChart } from '@/components/classic';
import { CountryGlobe, Esp32Board, ScanReadout, countryCentroid } from '@/components/device';
import IdMismatch from '@/components/IdMismatch';
import BenchmarksCard from '@/components/Benchmarks';
import RestartControl from '@/components/RestartControl';
import Screen from '@/components/Screen';
import { Bars, Button, Card, CardHeader, CopyText, Label, Pill, Segmented, Switch, s, type IconType } from '@/components/ui';
import { api } from '@/lib/api';
import {
  LEDS, SENSOR_LEDS, STALE_AFTER_MS, brokerSummary, chaseLedAt, liveStatus, comfortFromDewPoint, deviceFeed, dewPoint, heatIndex, linkFor, signalQuality, useDeviceFeed,
  type BrokerState, type DeviceState, type LedId, type LedMode, type LinkState, type LogEntry, type Sample,
} from '@/lib/device-feed';
import { useSession } from '@/lib/session';
import { C, MONO, type Tone } from '@/lib/theme';
import { ago, useNow } from '@/lib/time';

const LINK: Record<LinkState, { label: string; tone: Tone }> = {
  connecting: { label: 'Connecting', tone: 'warn' },
  connected: { label: 'Connected', tone: 'good' },
  reconnecting: { label: 'Reconnecting', tone: 'warn' },
  disconnected: { label: 'Disconnected', tone: 'bad' },
  error: { label: 'Error', tone: 'bad' },
  disabled: { label: 'Disabled', tone: 'muted' },
};

const BROKER: Record<BrokerState, { label: string; tone: Tone }> = {
  not_configured: { label: 'MQTT not connected', tone: 'muted' },
  connecting: { label: 'Connecting to MQTT…', tone: 'warn' },
  connected: { label: 'MQTT connected', tone: 'good' },
  disconnected: { label: 'MQTT disconnected', tone: 'bad' },
};

/** The four LED switches. In AUTO the firmware runs a chase loop: the lit LED is worked out from its clock, re-rendered just after each step. */
function LedCards({ d, controlsDisabled }: { d?: DeviceState; controlsDisabled: boolean }) {
  const ledMode = d?.ledMode;
  const manual = !ledMode || ledMode === 'MANUAL';
  const chase = ledMode === 'AUTO' ? d?.chase : undefined;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!chase) return;
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      const t = Date.now();
      setNow(t);
      const intoStep = (((t - chase.startedAt) % chase.stepMs) + chase.stepMs) % chase.stepMs;
      timer = setTimeout(tick, chase.stepMs - intoStep + 5); // just after the next step
    };
    tick();
    return () => clearTimeout(timer);
  }, [chase]);
  const lit = chase ? chaseLedAt(chase, now) : null;

  // SENSOR mode: the LEDs the device reports as blinking blink here too
  const sensor = ledMode === 'SENSOR' ? d?.sensorLeds : undefined;
  const blinking = sensor?.blink ?? [];
  const [blinkTick, setBlinkTick] = useState(0);
  const blinkOn = blinkTick % 2 === 0;
  const blinkKey = blinking.join(',');
  const periodMs = sensor?.periodMs ?? 500;
  useEffect(() => {
    if (!blinkKey) return;
    const id = setInterval(() => setBlinkTick((n) => n + 1), periodMs);
    return () => clearInterval(id);
  }, [blinkKey, periodMs]);
  const reason = (id: LedId) => {
    for (const metric of ['temperature', 'humidity'] as const) {
      const map = SENSOR_LEDS[metric];
      if (map.above === id && sensor?.[metric] === 'ABOVE') return `${metric} above benchmark`;
      if (map.below === id && sensor?.[metric] === 'BELOW') return `${metric} below benchmark`;
    }
    return null;
  };

  return (
    <>
      {LEDS.map((led) => {
        const reported = d?.leds[led.id] ?? { state: 'unknown' as const, pending: false };
        const isBlinking = !!sensor && blinking.includes(led.id);
        const sw: { state: 'on' | 'off' | 'unknown'; pending: boolean; error?: string } = lit
          ? { state: lit === led.id ? 'on' : 'off', pending: false }
          : sensor
            ? { state: isBlinking && blinkOn ? 'on' : 'off', pending: false }
            : reported;
        const why = isBlinking ? reason(led.id) : null;
        const on = sw.state === 'on';
        return (
          <View
            key={led.id}
            style={{ flexDirection: 'row', alignItems: 'center', gap: 14, borderRadius: 12, borderWidth: 1, padding: 12, borderColor: on ? `${led.color}55` : 'rgba(255,255,255,0.06)', backgroundColor: on ? 'rgba(255,255,255,0.04)' : 'rgba(255,255,255,0.015)' }}
          >
            <LedBulb color={led.color} state={sw.state} />
            <View style={{ flex: 1 }}>
              <Text style={{ fontSize: 14, fontWeight: '500', color: C.text }}>{led.label}</Text>
              <Text style={{ fontSize: 12, color: sw.error ? C.badSoft : C.faint }}>
                {isBlinking ? <Text style={{ fontWeight: '600', color: '#fde68a' }}>Blinking</Text> : (sw.error ?? (sw.pending ? 'Sending…' : on ? 'On' : sw.state === 'off' ? 'Off' : 'State unknown'))}
                {!manual && <Text style={{ color: C.muted }}> · {why ?? (ledMode === 'AUTO' ? 'Auto mode' : 'Sensor mode')}</Text>}
              </Text>
            </View>
            <Switch
              on={on}
              pending={sw.pending}
              disabled={controlsDisabled || !manual || !!d?.ledModePending}
              label={`${led.label} ${on ? 'on' : 'off'}`}
              onChange={(v) => d && deviceFeed.sendCommand({ device_id: d.deviceId, command: 'led', led: led.id, state: v ? 'ON' : 'OFF' })}
            />
          </View>
        );
      })}
    </>
  );
}

/** Extra switches beside the LEDs; at most one is on. Both off = MANUAL (each LED follows its own switch). */
const MODE_CARDS: { mode: Exclude<LedMode, 'MANUAL'>; label: string; icon: IconType; on: string; off: string }[] = [
  { mode: 'AUTO', label: 'Auto mode', icon: Repeat, on: 'On · LEDs light in turn', off: 'Off' },
  { mode: 'SENSOR', label: 'Sensor mode', icon: ScanLine, on: 'On · LEDs blink against the benchmarks', off: 'Off' },
];

/** Mode icon; the AUTO one turns slowly while the chase runs. */
function ModeIcon({ icon: Icon, color, spin }: { icon: IconType; color: string; spin: boolean }) {
  const [rot] = useState(() => new Animated.Value(0));
  useEffect(() => {
    if (!spin) return;
    rot.setValue(0);
    const loop = Animated.loop(Animated.timing(rot, { toValue: 1, duration: 4000, easing: Easing.linear, useNativeDriver: true }));
    loop.start();
    return () => { loop.stop(); rot.setValue(0); };
  }, [spin, rot]);
  const rotate = rot.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] });
  return (
    <Animated.View style={{ transform: [{ rotate }] }}>
      <Icon size={28} color={color} />
    </Animated.View>
  );
}

function telemetryState(d: DeviceState | undefined, now: number): { label: string; tone: Tone } {
  // the firmware reports a sensor that stopped answering; show that until a newer reading arrives
  const fault = d?.sensorFault;
  if (fault && (!d?.telemetryAt || d.telemetryAt < fault.at)) {
    return { label: `${fault.sensor ?? 'Sensor'} not responding${fault.failures ? ` · ${fault.failures} failed reads` : ''}`, tone: 'bad' };
  }
  if (!d?.telemetryAt) return { label: 'Waiting for data', tone: 'muted' };
  return now - d.telemetryAt <= STALE_AFTER_MS ? { label: 'Receiving data', tone: 'good' } : { label: `Stale · ${ago(d.telemetryAt, now)}`, tone: 'warn' };
}

function statusTone(status?: string): Tone {
  if (!status) return 'muted';
  if (['ONLINE', 'ACTIVE'].includes(status)) return 'good';
  if (['STANDBY', 'SLEEP', 'IDLE'].includes(status)) return 'warn';
  if (['OFFLINE', 'ERROR', 'DISCONNECTED'].includes(status)) return 'bad';
  return 'info';
}

const DECIMALS = 3;
type LiveView = 'cards' | 'classic';
const VIEW_KEY = 'so.liveView';
const WINDOWS = [
  { value: '120000', label: '2 min' },
  { value: '600000', label: '10 min' },
  { value: '1800000', label: '30 min' },
] as const;
type WindowValue = (typeof WINDOWS)[number]['value'];

/** Readings inside the chart window, used to size the neon bar's AUTO range. */
function recentValues(d: DeviceState | undefined, field: 'temperature' | 'humidity', now: number, windowMs: number) {
  return (d?.history ?? []).filter((x) => x.t >= now - windowMs && typeof x[field] === 'number').map((x) => x[field] as number);
}
/** Coordinates are resolved by the API from the reported city (absent in direct MQTT mode). */
interface DeviceRecord {
  id: string;
  hardwareId: string;
  name: string;
  latitude?: number | null;
  longitude?: number | null;
  benchmarkTemperature?: number | null;
  benchmarkHumidity?: number | null;
}
interface ReadingRow { temperature: number | null; humidity: number | null; recordedAt: string }
const round3 = (v: number | null) => (v === null ? undefined : Math.round(v * 1000) / 1000);

function stats(values: number[]) {
  if (!values.length) return null;
  return { min: Math.min(...values), max: Math.max(...values), avg: values.reduce((a, b) => a + b, 0) / values.length };
}

/* ------------------------------------------------------------------ */

export default function LiveDeviceScreen() {
  const router = useRouter();
  const feed = useDeviceFeed();
  const now = useNow();
  const { session } = useSession();
  const isAdmin = session?.user.role === 'admin';
  const [selected, setSelected] = useState<string | null>(null);
  const [locked, setLocked] = useState(false);

  // configured devices first, then any other device_id seen on a wildcard topic
  const ids = useMemo(() => {
    const configured = Object.values(feed.links).map((l) => l.deviceId);
    return [...new Set([...configured, ...feed.order])];
  }, [feed.links, feed.order]);
  const id = selected && ids.includes(selected) ? selected : (ids.find((x) => feed.devices[x] && Object.values(feed.links).some((l) => l.deviceId === x)) ?? ids[0]);
  const d = id ? feed.devices[id] : undefined;
  const link = linkFor(feed, id);

  // Cards or Classic layout, remembered on the phone.
  const [view, setView] = useState<LiveView>('cards');
  const [windowMs, setWindowMs] = useState<WindowValue>('120000');
  useEffect(() => {
    AsyncStorage.multiGet([VIEW_KEY, `${VIEW_KEY}.window`])
      .then(([[, v], [, w]]) => {
        if (v === 'cards' || v === 'classic') setView(v);
        if (WINDOWS.some((o) => o.value === w)) setWindowMs(w as WindowValue);
      })
      .catch(() => {});
  }, []);
  const changeView = (v: LiveView) => {
    setView(v);
    AsyncStorage.setItem(VIEW_KEY, v).catch(() => {});
  };
  const changeWindow = (w: WindowValue) => {
    setWindowMs(w);
    AsyncStorage.setItem(`${VIEW_KEY}.window`, w).catch(() => {});
  };

  const devices = useQuery({ queryKey: ['devices'], queryFn: () => api<DeviceRecord[]>('devices'), refetchInterval: 60_000 });
  const record = devices.data?.find((x) => x.hardwareId === id) ?? (link ? devices.data?.find((x) => x.hardwareId === link.deviceId) : undefined);
  // The red "live" dot is shown only while the device is online: an ONLINE/ACTIVE status, or —
  // when the firmware sends no status — telemetry received within the stale window.
  // shown status: OFFLINE as soon as the device goes silent (power cut), not only when the broker says so
  const status = liveStatus(d, now);
  const deviceLive = status ? statusTone(status) === 'good' : !!d?.telemetryAt && now - d.telemetryAt <= STALE_AFTER_MS;
  // API coordinates when available; otherwise (direct mode) the centre of the reported country.
  const coords = record?.latitude != null && record?.longitude != null
    ? { lat: record.latitude, lon: record.longitude }
    : countryCentroid(d?.telemetry?.location?.country);
  const marker = useMemo(() => (coords && deviceLive ? coords : undefined), [coords?.lat, coords?.lon, deviceLive]); // eslint-disable-line react-hooks/exhaustive-deps

  // Pre-fill trends with the last readings stored in PostgreSQL so charts aren't empty after a restart.
  const recent = useQuery({
    queryKey: ['recent-readings', record?.id],
    enabled: !!record?.id,
    staleTime: Infinity,
    queryFn: () => api<ReadingRow[]>(`telemetry/latest?limit=500&deviceId=${record!.id}`),
  });
  useEffect(() => {
    if (!id || !recent.data) return;
    deviceFeed.seedHistory(id, recent.data.map((r) => ({ t: Date.parse(r.recordedAt), temperature: round3(r.temperature), humidity: round3(r.humidity) })));
  }, [id, recent.data]);

  const t = d?.telemetry;
  const loc = t?.location;
  const tele = telemetryState(d, now);
  const broker = BROKER[brokerSummary(feed)];
  const linkView = link ? LINK[link.state] : { label: 'Not configured', tone: 'muted' as Tone };
  const canCommand = !!link?.canCommand;
  const controlsDisabled = !canCommand || !d;

  const tempStats = useMemo(() => stats(d?.history.flatMap((x) => (typeof x.temperature === 'number' ? [x.temperature] : [])) ?? []), [d?.history]);
  const humStats = useMemo(() => stats(d?.history.flatMap((x) => (typeof x.humidity === 'number' ? [x.humidity] : [])) ?? []), [d?.history]);

  const climate = t?.temperature !== undefined && t?.humidity !== undefined ? { dp: dewPoint(t.temperature, t.humidity), hi: heatIndex(t.temperature, t.humidity) } : null;
  const comfort = climate ? comfortFromDewPoint(climate.dp) : null;
  const signal = typeof t?.rssi === 'number' ? signalQuality(t.rssi) : null;
  const mode = d?.power.state === 'on' ? 'Active mode' : d?.power.state === 'off' ? 'Standby mode' : 'Mode unknown';

  return (
    <Screen onRefresh={() => Promise.all([devices.refetch(), recent.refetch()])}>
      <View style={{ gap: 10 }}>
        <Text style={s.sub}>{id ? `Streaming ${id} over MQTT · updates as messages arrive` : 'Real-time view of your ESP32 over MQTT'}</Text>
        <View style={[s.row, { justifyContent: 'space-between', flexWrap: 'wrap' }]}>
          <Pill tone={broker.tone} pulse={broker.tone === 'good' || broker.tone === 'warn'}>{broker.label}</Pill>
          <Segmented value={view} onChange={changeView} options={[{ value: 'cards', label: 'Cards' }, { value: 'classic', label: 'Classic' }]} scroll />
        </View>
        {ids.length > 1 && (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
            {ids.map((o) => (
              <Pressable
                key={o}
                onPress={() => setSelected(o)}
                style={{ paddingHorizontal: 12, paddingVertical: 7, borderRadius: 999, borderWidth: 1, borderColor: o === id ? 'rgba(45,212,191,0.5)' : C.border, backgroundColor: o === id ? 'rgba(20,184,166,0.12)' : C.fill }}
              >
                <Text style={{ fontFamily: MONO, fontSize: 12, color: o === id ? C.brandSoft : C.muted }}>{o}</Text>
              </Pressable>
            ))}
          </ScrollView>
        )}
      </View>

      {Object.values(feed.links).map((l) => <IdMismatch key={l.connectionId} link={l} />)}

      {view === 'classic' ? (
        <>
          {/* compact device strip */}
          <Card style={{ padding: 14, gap: 8 }}>
            <View style={[s.row, { flexWrap: 'wrap' }]}>
              <Text style={{ fontFamily: MONO, fontSize: 16, fontWeight: '600', color: C.textStrong }}>{id ?? 'No device yet'}</Text>
              {d?.sensorType && <Pill tone="warn" icon={Cpu}>{d.sensorType}</Pill>}
              <Pill tone={statusTone(status)} pulse={statusTone(status) === 'good'}>{status ?? 'No status yet'}</Pill>
            </View>
            <View style={[s.row, { flexWrap: 'wrap', gap: 6 }]}>
              <MapPin size={13} color={C.muted} />
              <Text style={{ fontSize: 13, color: C.muted }}>{loc?.city ? [loc.city, loc.country].filter(Boolean).join(', ') : '—'}</Text>
              <Text style={{ fontSize: 13, color: C.faint }}>· Last message <Text style={{ color: C.textDim }}>{ago(Math.max(d?.telemetryAt ?? 0, d?.statusAt ?? 0) || undefined, now)}</Text></Text>
            </View>
            <View style={[s.row, { justifyContent: 'space-between', flexWrap: 'wrap' }]}>
              <Pill tone={tele.tone} pulse={tele.tone === 'good'}>{tele.label}</Pill>
              <Segmented value={windowMs} onChange={changeWindow} options={WINDOWS} scroll />
            </View>
            <RestartControl device={d} hardwareId={id} online={deviceLive && !controlsDisabled} isAdmin={isAdmin} compact />
            {!id && (
              <Button title="Open device setup" variant="ghost" small onPress={() => router.push('/setup')} style={{ alignSelf: 'flex-start' }} />
            )}
          </Card>

          <View style={{ borderRadius: 12, backgroundColor: '#e7e9ee', padding: 8, gap: 8 }}>
            <RealtimeChart title="Temperature" seriesName="Temperature, °C" unit="°C" samples={d?.history ?? []} field="temperature" digits={DECIMALS} windowMs={Number(windowMs)} />
            <NeonBar
              label="Temperature °C"
              value={t?.temperature}
              min={-40}
              max={d?.sensorType === 'DHT22' ? 80 : 125}
              minSpan={1}
              history={recentValues(d, 'temperature', now, Number(windowMs))}
              updatedAt={d?.telemetryAt}
              fill={['#c084fc', '#f0abfc']}
              digits={DECIMALS}
            />
            <RealtimeChart title="Humidity Level" seriesName="Humidity, %" unit="%" samples={d?.history ?? []} field="humidity" digits={DECIMALS} windowMs={Number(windowMs)} />
            <NeonBar
              label="Humidity %"
              value={t?.humidity}
              min={0}
              max={100}
              minSpan={2}
              history={recentValues(d, 'humidity', now, Number(windowMs))}
              updatedAt={d?.telemetryAt}
              fill={['#2563eb', '#60a5fa']}
              digits={DECIMALS}
            />
            <CombinedRealtimeChart samples={d?.history ?? []} digits={2} />
          </View>

          <BenchmarksCard hardwareId={id} device={d} saved={{ temperature: record?.benchmarkTemperature ?? null, humidity: record?.benchmarkHumidity ?? null }} />

          <MessageStream entries={feed.log} now={now} />
        </>
      ) : (
      <>

      {/* ---------------- Device hero ---------------- */}
      <Card style={{ padding: 16, gap: 16 }}>
        <View style={{ position: 'absolute', right: -80, top: -80, width: 220, height: 220, borderRadius: 110, backgroundColor: 'rgba(20,184,166,0.07)' }} />
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
          <View
            style={{
              borderRadius: 16, borderWidth: 1, padding: 8,
              borderColor: tele.tone === 'good' ? 'rgba(45,212,191,0.3)' : 'rgba(255,255,255,0.1)',
              backgroundColor: tele.tone === 'good' ? 'rgba(20,184,166,0.06)' : 'rgba(255,255,255,0.02)',
              shadowColor: C.brand, shadowOpacity: tele.tone === 'good' ? 0.5 : 0, shadowRadius: 18, shadowOffset: { width: 0, height: 0 },
            }}
          >
            <Esp32Board live={tele.tone === 'good'} width={78} />
          </View>
          <View style={{ alignItems: 'center', gap: 12 }}>
            <PowerControl
              sw={d?.power ?? { state: 'unknown', pending: false }}
              disabled={controlsDisabled}
              onToggle={() => d && deviceFeed.sendCommand({ device_id: d.deviceId, command: 'power', state: d.power.state === 'on' ? 'OFF' : 'ON' })}
            />
            <RestartControl device={d} hardwareId={id} online={deviceLive && !controlsDisabled} isAdmin={isAdmin} />
          </View>
        </View>
        <View>
          <View style={{ minWidth: 0, gap: 8 }}>
            <Text style={{ fontFamily: MONO, fontSize: 22, fontWeight: '600', color: C.textStrong }} numberOfLines={1} adjustsFontSizeToFit>{id ?? 'No device yet'}</Text>
            <View style={[s.row, { flexWrap: 'wrap' }]}>
              {d?.sensorType && <Pill tone="warn" icon={Cpu}>{d.sensorType}</Pill>}
              <Pill tone={statusTone(status)} pulse={statusTone(status) === 'good'}>{status ?? 'No status yet'}</Pill>
            </View>
            <View style={[s.row, { gap: 6, flexWrap: 'wrap' }]}>
              <MapPin size={13} color={C.muted} />
              <Text style={{ fontSize: 13, color: C.muted }}>{loc?.city ? [loc.city, loc.country].filter(Boolean).join(', ') : 'Location not reported yet'}</Text>
              <Text style={{ fontSize: 13, color: d?.power.state === 'on' ? C.brandSoft : d?.power.state === 'off' ? C.warnSoft : C.faint }}>· {mode}</Text>
            </View>
          </View>
        </View>

        {!id && (
          <View style={{ gap: 10 }}>
            <Text style={{ fontSize: 13, color: C.muted }}>
              Add a device and its MQTT broker credentials in Device setup. Live data appears here as soon as the broker delivers the first message.
            </Text>
            <Button title="Open device setup" variant="ghost" small onPress={() => router.push('/setup')} style={{ alignSelf: 'flex-start' }} />
          </View>
        )}
        {id && !d && (
          <Text style={{ fontSize: 13, color: C.muted }}>
            {link?.state === 'connected' ? 'Subscribed and waiting for the first telemetry or status message from the device…' : link?.error ?? 'Connecting to the MQTT broker…'}
          </Text>
        )}

        <View style={{ flexDirection: 'row', flexWrap: 'wrap', rowGap: 12 }}>
          <Stat label="Last message" value={ago(Math.max(d?.telemetryAt ?? 0, d?.statusAt ?? 0) || undefined, now)} />
          <Stat label="Message #" value={d?.lastMessageId?.toLocaleString() ?? '—'} mono />
          <View style={{ width: '50%' }}>
            <Label>Signal</Label>
            <View style={[s.row, { marginTop: 4 }]}>
              {signal ? (
                <>
                  <Bars count={signal.bars} color={signal.bars >= 3 ? C.good : signal.bars === 2 ? C.warn : C.bad} />
                  <Text style={{ fontFamily: MONO, fontSize: 12, color: C.text }}>{t!.rssi} dBm</Text>
                </>
              ) : (
                <Text style={{ color: C.text }}>—</Text>
              )}
            </View>
          </View>
          <Stat label="Device clock" value={d?.deviceTimestamp?.toLocaleString() ?? '—'} mono />
        </View>
      </Card>

      {/* ---------------- Location ---------------- */}
      <Card>
        <CardHeader title="Location & network" icon={MapPin} right={loc?.country ? <Text style={{ fontSize: 12, color: C.faint }}>{loc.country}</Text> : undefined} />
        <View style={{ paddingHorizontal: 16, paddingTop: 12, gap: 12 }}>
          {/* HUD read-out: reserved row, so it never overlaps the globe or the details */}
          <View style={{ minHeight: 30 }}>
            <ScanReadout locked={locked && !!marker} name={record?.name || id || 'Device'} active={!!marker} offline={!!coords && !deviceLive} />
          </View>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 16 }}>
            <CountryGlobe country={loc?.country} size={132} marker={marker} onLockChange={setLocked} />
            <View style={{ flex: 1, minWidth: 0, gap: 10 }}>
              <View>
                <Label>City</Label>
                <Text style={{ marginTop: 2, fontSize: 14, color: C.text }} numberOfLines={1}>{loc?.city ?? '—'}</Text>
              </View>
              <View>
                <Label>Region</Label>
                <Text style={{ marginTop: 2, fontSize: 14, color: C.text }} numberOfLines={1}>{loc?.region ?? '—'}</Text>
              </View>
              <View>
                <Label>Local IP</Label>
                <View style={{ marginTop: 2, alignSelf: 'flex-start' }}><CopyText value={loc?.local_ip} /></View>
              </View>
            </View>
          </View>
        </View>
        <View style={{ paddingVertical: 4 }}>
          <Row k="Device" v={record?.name || id || '—'} />
        </View>
      </Card>

      {/* ---------------- Climate ---------------- */}
      <ClimateCard title="Temperature" icon={Thermometer} iconColor="#fdba74" unit="°C" value={t?.temperature} min={0} max={50} ticks={[0, 10, 20, 30, 40, 50]} stops={['#3b82f6', '#2dd4bf', '#e9c46a', '#f43f5e']} st={tempStats} spark="#e9c46a" tele={tele} samples={d?.history ?? []} field="temperature" />
      <ClimateCard title="Humidity" icon={Droplets} iconColor="#7dd3fc" unit="% RH" value={t?.humidity} min={0} max={100} ticks={[0, 25, 50, 75, 100]} stops={['#e9c46a', '#2dd4bf', '#3b82f6']} st={humStats} spark="#3b82f6" tele={tele} samples={d?.history ?? []} field="humidity" />

      <Card>
        <CardHeader
          title="Comfort"
          icon={Gauge}
          right={comfort ? <Pill tone={comfort.tone === 'good' ? 'good' : comfort.tone === 'bad' ? 'bad' : comfort.tone === 'warn' ? 'warn' : 'info'}>{comfort.label}</Pill> : undefined}
        />
        <View style={{ padding: 16, gap: 16 }}>
          <View style={{ flexDirection: 'row', gap: 12 }}>
            <Tile label="Feels like" value={climate ? climate.hi.toFixed(1) : '—'} unit="°C" hint="Heat index" />
            <Tile label="Dew point" value={climate ? climate.dp.toFixed(1) : '—'} unit="°C" hint="Condensation point" />
          </View>
          <View>
            <View style={{ height: 10, borderRadius: 5, flexDirection: 'row', overflow: 'hidden' }}>
              {['#3b82f6', '#2dd4bf', '#22c55e', '#e9c46a', '#f43f5e'].map((c) => <View key={c} style={{ flex: 1, backgroundColor: c }} />)}
            </View>
            {climate && (
              <View
                style={{
                  position: 'absolute', top: -3, width: 16, height: 16, borderRadius: 8, borderWidth: 2, borderColor: '#fff', backgroundColor: C.surface,
                  left: `${Math.min(100, Math.max(0, (climate.dp / 26) * 100))}%`, marginLeft: -8,
                }}
              />
            )}
            <View style={{ marginTop: 6, flexDirection: 'row', justifyContent: 'space-between' }}>
              {['Dry', 'Comfortable', 'Humid', 'Oppressive'].map((l) => <Label key={l} style={{ fontSize: 9.5 }}>{l}</Label>)}
            </View>
          </View>
          <Text style={{ fontSize: 12, color: C.faint }}>Derived on the phone from the live temperature and humidity readings.</Text>
        </View>
      </Card>

      {/* ---------------- Components ---------------- */}
      <Card>
        <CardHeader
          title="Connected components"
          icon={Lightbulb}
          iconColor={C.accentSoft}
          subtitle={canCommand ? 'Toggle to publish a command to the device' : link && link.state === 'connected' ? 'Read-only — set a command topic in Device setup to enable control' : 'Read-only until the broker connection is up'}
        />
        <View style={{ padding: 12, gap: 10 }}>
          <LedCards d={d} controlsDisabled={controlsDisabled} />
          {MODE_CARDS.map((m) => {
            const ledMode = d?.ledMode;
            const active = (d?.ledModePending ?? ledMode) === m.mode;
            return (
              <View
                key={m.mode}
                style={{ flexDirection: 'row', alignItems: 'center', gap: 14, borderRadius: 12, borderWidth: 1, padding: 12, borderColor: active ? 'rgba(45,212,191,0.4)' : 'rgba(255,255,255,0.06)', backgroundColor: active ? 'rgba(20,184,166,0.06)' : 'rgba(255,255,255,0.015)' }}
              >
                <View style={{ width: 36, height: 48, alignItems: 'center', justifyContent: 'center' }}>
                  <ModeIcon icon={m.icon} color={active ? C.brandSoft : C.faint} spin={active && m.mode === 'AUTO'} />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={{ fontSize: 14, fontWeight: '500', color: C.text }}>{m.label}</Text>
                  <Text style={{ fontSize: 12, color: C.faint }}>
                    {d?.ledModePending === m.mode ? 'Sending…' : !ledMode ? 'State unknown' : active ? m.on : m.off}
                  </Text>
                </View>
                <Switch
                  on={!!ledMode && active}
                  pending={!!d?.ledModePending}
                  disabled={controlsDisabled}
                  label={`${m.label} ${active ? 'on' : 'off'}`}
                  onChange={(v) => d && deviceFeed.sendCommand({ device_id: d.deviceId, command: 'mode', mode: v ? m.mode : 'MANUAL' })}
                />
              </View>
            );
          })}
          {d?.ledModeError ? <Text style={{ fontSize: 12, color: C.badSoft }}>{d.ledModeError}</Text> : null}
        </View>
      </Card>

      {/* ---------------- Link health ---------------- */}
      <Card>
        <CardHeader title="Link health" icon={Activity} />
        {([
          { icon: Cpu, label: 'Device status', v: status ?? 'No status yet', tone: statusTone(status) },
          { icon: Power, label: 'ESP32 mode', v: mode.replace(' mode', ''), tone: (d?.power.state === 'on' ? 'good' : d?.power.state === 'off' ? 'warn' : 'muted') as Tone },
          { icon: Wifi, label: 'Wi-Fi', v: t?.wifi_connected === undefined ? 'Unknown' : t.wifi_connected ? 'Connected' : 'Disconnected', tone: (t?.wifi_connected === undefined ? 'muted' : t.wifi_connected ? 'good' : 'bad') as Tone },
          { icon: Server, label: 'MQTT broker', v: linkView.label, tone: linkView.tone },
          { icon: Radio, label: 'Telemetry', v: tele.tone === 'good' ? 'Running' : tele.label, tone: tele.tone },
          { icon: Network, label: 'Signal', v: signal ? `${signal.label} · ${t!.rssi} dBm` : 'Unknown', tone: (signal ? (signal.bars >= 3 ? 'good' : signal.bars === 2 ? 'warn' : 'bad') : 'muted') as Tone },
          { icon: canCommand ? Terminal : CircleSlash, label: 'Remote commands', v: canCommand ? 'Enabled' : 'Not available', tone: (canCommand ? 'good' : 'muted') as Tone },
        ] satisfies { icon: IconType; label: string; v: string; tone: Tone }[]).map((row, i, arr) => (
          <View key={row.label} style={[s.kv, i < arr.length - 1 && s.divider]}>
            <View style={s.row}>
              <row.icon size={16} color={C.faint} />
              <Text style={{ fontSize: 14, color: C.textDim }}>{row.label}</Text>
            </View>
            <Pill tone={row.tone}>{row.v}</Pill>
          </View>
        ))}
        {link?.error && link.state !== 'connected' && <Text style={{ paddingHorizontal: 16, paddingBottom: 12, fontSize: 12, color: C.badSoft }}>{link.error}</Text>}
      </Card>

      {/* ---------------- Sensor benchmarks ---------------- */}
      <BenchmarksCard hardwareId={id} device={d} saved={{ temperature: record?.benchmarkTemperature ?? null, humidity: record?.benchmarkHumidity ?? null }} />

      <MessageStream entries={feed.log} now={now} />
      </>
      )}
    </Screen>
  );
}

/* ------------------------------------------------------------------ */

function Stat({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <View style={{ width: '50%' }}>
      <Label>{label}</Label>
      <Text style={{ marginTop: 3, fontSize: 14, color: C.text, fontFamily: mono ? MONO : undefined }} numberOfLines={1}>{value}</Text>
    </View>
  );
}

function Row({ k, v }: { k: string; v: string }) {
  return (
    <View style={s.kv}>
      <Text style={s.kvKey}>{k}</Text>
      <Text style={s.kvVal} numberOfLines={1}>{v}</Text>
    </View>
  );
}

function Tile({ label, value, unit, hint }: { label: string; value: string; unit: string; hint: string }) {
  return (
    <View style={{ flex: 1, borderRadius: 12, borderWidth: 1, borderColor: 'rgba(255,255,255,0.06)', backgroundColor: 'rgba(255,255,255,0.02)', padding: 14 }}>
      <Label>{label}</Label>
      <Text style={{ marginTop: 4, fontSize: 24, fontWeight: '600', color: C.textStrong }}>
        {value}<Text style={{ fontSize: 13, fontWeight: '400', color: C.muted }}> {unit}</Text>
      </Text>
      <Text style={{ marginTop: 2, fontSize: 11, color: C.faint }}>{hint}</Text>
    </View>
  );
}

function ClimateCard({
  title, icon, iconColor, unit, value, min, max, ticks, stops, st, spark, tele, samples, field,
}: {
  title: string; icon: IconType; iconColor: string; unit: string; value?: number; min: number; max: number; ticks: number[]; stops: string[];
  st: { min: number; max: number; avg: number } | null; spark: string; tele: { label: string; tone: Tone }; samples: Sample[]; field: 'temperature' | 'humidity';
}) {
  const [full, setFull] = useState(false);
  const { width, height } = useWindowDimensions();
  const Icon = icon;
  const statsRow = (big: boolean) => (
    <View style={big ? { flexDirection: 'row', gap: 10 } : { flexDirection: 'row', borderTopWidth: 1, borderTopColor: 'rgba(255,255,255,0.06)', paddingVertical: 12, marginTop: 6 }}>
      {(['min', 'avg', 'max'] as const).map((k) => (
        <View
          key={k}
          style={[{ flex: 1, alignItems: 'center' }, big && { borderRadius: 12, borderWidth: 1, borderColor: 'rgba(255,255,255,0.06)', backgroundColor: 'rgba(255,255,255,0.02)', paddingVertical: 10 }]}
        >
          <Label>{k}</Label>
          <Text style={{ marginTop: 2, fontFamily: MONO, fontSize: big ? 17 : 13, color: C.textDim }}>{st ? st[k].toFixed(DECIMALS) : '—'}</Text>
        </View>
      ))}
    </View>
  );
  return (
    <Card>
      <CardHeader
        title={title}
        icon={icon}
        iconColor={iconColor}
        right={
          <View style={[s.row, { gap: 10 }]}>
            <Pill tone={tele.tone} pulse={tele.tone === 'good'}>{tele.label}</Pill>
            <Pressable onPress={() => setFull(true)} hitSlop={10} accessibilityRole="button" accessibilityLabel={`${title} full screen`}>
              <Maximize2 size={16} color={C.faint} />
            </Pressable>
          </View>
        }
      />
      <View style={{ paddingHorizontal: 16, paddingTop: 10 }}>
        <View style={{ alignItems: 'center' }}>
          <ArcGauge value={value} min={min} max={max} unit={unit} ticks={ticks} stops={stops} digits={DECIMALS} size={230} />
        </View>
        <Sparkline samples={samples} field={field} color={spark} />
        {statsRow(false)}
      </View>

      {/* Full screen swaps the sparkline for a large session chart below the dial. */}
      <FullScreen open={full} onClose={() => setFull(false)} dark>
        <View style={{ flex: 1, backgroundColor: C.bg, borderRadius: 12, gap: 14 }}>
          <View style={[s.row, { justifyContent: 'space-between', paddingHorizontal: 4 }]}>
            <View style={[s.row, { flexShrink: 1 }]}>
              <Icon size={18} color={iconColor} />
              <Text style={{ fontSize: 18, fontWeight: '600', color: C.textStrong }}>{title}</Text>
              <Pill tone={tele.tone} pulse={tele.tone === 'good'}>{tele.label}</Pill>
            </View>
            <Pressable onPress={() => setFull(false)} hitSlop={10} accessibilityRole="button" accessibilityLabel="Exit full screen" style={{ padding: 4 }}>
              <X size={20} color={C.muted} />
            </Pressable>
          </View>
          <ScrollView contentContainerStyle={{ gap: 14 }}>
            <View style={{ alignItems: 'center' }}>
              <ArcGauge value={value} min={min} max={max} unit={unit} ticks={ticks} stops={stops} digits={DECIMALS} size={Math.min(width - 60, 340)} />
            </View>
            {statsRow(true)}
            <View style={{ borderRadius: 12, borderWidth: 1, borderColor: 'rgba(255,255,255,0.06)', padding: 4 }}>
              <ChartCard
                title={title}
                subtitle="This session · up to the last 30 minutes · gaps show when the device was offline"
                seriesName={`${title}, ${unit}`}
                unit={unit}
                samples={samples}
                field={field}
                color={spark}
                windowMs={30 * 60_000}
                digits={DECIMALS}
                height={Math.max(240, height * 0.36)}
                full={false}
                dark
              />
            </View>
          </ScrollView>
        </View>
      </FullScreen>
    </Card>
  );
}

function MessageStream({ entries, now }: { entries: LogEntry[]; now: number }) {
  const KIND: Record<LogEntry['kind'], Tone> = { telemetry: 'info', status: 'good', command: 'warn', sensor: 'bad', rejected: 'bad' };
  const [open, setOpen] = useState<number | null>(null);
  const shown = entries.slice(0, 25);
  return (
    <Card>
      <CardHeader
        title="Message stream"
        icon={Terminal}
        subtitle="Latest MQTT messages and commands · tap a row for the raw payload"
        right={<Text style={{ fontFamily: MONO, fontSize: 11, color: C.faint }}>{entries.length} in buffer</Text>}
      />
      {entries.length === 0 ? (
        <View style={{ alignItems: 'center', padding: 28 }}>
          <Radio size={22} color={C.faint} />
          <Text style={{ marginTop: 10, fontSize: 14, fontWeight: '500', color: C.text }}>No messages yet</Text>
          <Text style={{ marginTop: 4, fontSize: 12, color: C.faint, textAlign: 'center' }}>Messages appear here the moment the MQTT subscription delivers them.</Text>
        </View>
      ) : (
        shown.map((e, i) => {
          const p = e.payload as { message_id?: number } | null;
          const isOpen = open === e.seq;
          return (
            <View key={e.seq} style={i < shown.length - 1 ? s.divider : undefined}>
              <Pressable onPress={() => setOpen(isOpen ? null : e.seq)} style={({ pressed }) => [{ paddingHorizontal: 16, paddingVertical: 10, gap: 4 }, pressed && { backgroundColor: 'rgba(255,255,255,0.02)' }]}>
                <View style={s.row}>
                  <Text style={{ fontFamily: MONO, fontSize: 11, color: C.muted }}>{new Date(e.receivedAt).toLocaleTimeString()}</Text>
                  <Pill tone={KIND[e.kind]}>{e.kind}</Pill>
                  <Text style={{ marginLeft: 'auto', fontFamily: MONO, fontSize: 11, color: C.faint }}>
                    {p?.message_id !== undefined ? `#${p.message_id} · ` : ''}{ago(e.receivedAt, now)}
                  </Text>
                </View>
                <Text style={{ fontFamily: MONO, fontSize: 12, color: C.textDim }} numberOfLines={1}>{e.topic}</Text>
              </Pressable>
              {isOpen && (
                <ScrollView horizontal style={{ marginHorizontal: 16, marginBottom: 12, borderRadius: 8, borderWidth: 1, borderColor: 'rgba(255,255,255,0.06)', backgroundColor: C.bg }}>
                  <Text selectable style={{ padding: 12, fontFamily: MONO, fontSize: 11, lineHeight: 16, color: C.textDim }}>
                    {e.note ? `// ${e.note}\n` : ''}
                    {JSON.stringify(e.payload, null, 2)}
                  </Text>
                </ScrollView>
              )}
            </View>
          );
        })
      )}
    </Card>
  );
}
