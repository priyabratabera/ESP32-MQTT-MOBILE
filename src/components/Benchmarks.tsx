/**
 * Sensor benchmarks (mobile version of the web console's Benchmarks card): saved with
 * PUT /devices/:id/benchmarks (or on the phone in direct MQTT mode) and sent to the device, which keeps
 * them in flash. In SENSOR LED mode: temperature above → red blinks, below → green; humidity above →
 * blue, below → white.
 */
import { useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Droplets, RefreshCw, Target, Thermometer, XCircle } from 'lucide-react-native';
import { useMemo, useState } from 'react';
import { Text, TextInput, View } from 'react-native';
import { Button, Card, CardHeader, s, type IconType } from '@/components/ui';
import { api } from '@/lib/api';
import { LEDS, SENSOR_LEDS, type Benchmarks, type DeviceState } from '@/lib/device-feed';
import { C, MONO } from '@/lib/theme';

type Metric = 'temperature' | 'humidity';

const METRICS: { key: Metric; label: string; unit: string; min: number; max: number; icon: IconType }[] = [
  { key: 'temperature', label: 'Temperature', unit: '°C', min: -40, max: 80, icon: Thermometer },
  { key: 'humidity', label: 'Humidity', unit: '%', min: 0, max: 100, icon: Droplets },
];

const ledOf = (id: string) => LEDS.find((l) => l.id === id)!;
const fmt = (v: number | null | undefined) => (v === null || v === undefined ? '' : String(v));
const same = (a: number | null | undefined, b: number | null | undefined) => (a ?? null) === (b ?? null) || (a != null && b != null && Math.abs(a - b) < 0.05);

interface SaveResult {
  saved: Benchmarks;
  sentToDevice: boolean;
  error?: string;
}

export default function BenchmarksCard({ hardwareId, saved, device }: { hardwareId?: string; saved: Benchmarks; device?: DeviceState }) {
  const qc = useQueryClient();
  // null = not editing: the boxes show the saved values (and follow them when they change)
  const [edit, setEdit] = useState<Record<Metric, string> | null>(null);
  const dirty = edit !== null;
  const draft: Record<Metric, string> = edit ?? { temperature: fmt(saved.temperature), humidity: fmt(saved.humidity) };
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ tone: 'good' | 'warn' | 'bad'; text: string } | null>(null);

  const parsed = useMemo(() => {
    const values: Record<Metric, number | null> = { temperature: null, humidity: null };
    const errors: Partial<Record<Metric, string>> = {};
    for (const m of METRICS) {
      const raw = draft[m.key].trim().replace(',', '.');
      if (!raw) continue;
      const n = Number(raw);
      if (!Number.isFinite(n)) errors[m.key] = 'Enter a number';
      else if (n < m.min || n > m.max) errors[m.key] = `Between ${m.min} and ${m.max} ${m.unit}`;
      else values[m.key] = Math.round(n * 10) / 10;
    }
    return { values, errors };
  }, [draft]);

  const changed = !same(parsed.values.temperature, saved.temperature) || !same(parsed.values.humidity, saved.humidity);
  const invalid = Object.keys(parsed.errors).length > 0;

  const save = async () => {
    if (!hardwareId || invalid) return;
    setBusy(true);
    setResult(null);
    try {
      const r = await api<SaveResult>(`devices/${encodeURIComponent(hardwareId)}/benchmarks`, { method: 'PUT', body: JSON.stringify(parsed.values) });
      await qc.invalidateQueries({ queryKey: ['devices'] });
      setEdit(null);
      setResult(
        r.sentToDevice
          ? { tone: 'good', text: 'Saved and sent to the device' }
          : { tone: 'warn', text: `Saved. Not sent yet (${r.error ?? 'device unreachable'}).` },
      );
    } catch (e) {
      setResult({ tone: 'bad', text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const reported = device?.benchmarks;
  const sensorOn = device?.ledMode === 'SENSOR';

  return (
    <Card>
      <CardHeader
        title="Sensor benchmarks"
        icon={Target}
        subtitle={`Used by Sensor mode in Connected components: above a benchmark one LED blinks, below it another.${sensorOn ? '' : ' Sensor mode is off right now.'}`}
      />
      <View style={{ padding: 14, gap: 12 }}>
        {METRICS.map((m) => {
          const live = device?.telemetry?.[m.key];
          const bench = parsed.values[m.key];
          const leds = SENSOR_LEDS[m.key];
          const cmp = live == null || bench == null ? null : live > bench ? 'above' : live < bench ? 'below' : 'equal';
          const onDevice = reported?.[m.key];
          const synced = reported !== undefined && same(onDevice, saved[m.key]);
          const error = parsed.errors[m.key];
          return (
            <View key={m.key} style={{ borderRadius: 12, borderWidth: 1, borderColor: C.border, backgroundColor: 'rgba(255,255,255,0.015)', padding: 12, gap: 8 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <m.icon size={16} color={C.muted} />
                <Text style={{ fontSize: 14, fontWeight: '500', color: C.text }}>{m.label} benchmark</Text>
              </View>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <TextInput
                  style={[s.input, { flex: 1, fontFamily: MONO }, error ? { borderColor: 'rgba(251,113,133,0.6)' } : null]}
                  value={draft[m.key]}
                  onChangeText={(v) => {
                    setEdit({ ...draft, [m.key]: v });
                    setResult(null);
                  }}
                  placeholder="Not set"
                  placeholderTextColor={C.faint}
                  keyboardType="numbers-and-punctuation"
                  accessibilityLabel={`${m.label} benchmark in ${m.unit}`}
                  returnKeyType="done"
                />
                <Text style={{ width: 24, fontSize: 14, color: C.muted }}>{m.unit}</Text>
              </View>
              {error ? (
                <Text style={{ fontSize: 12, color: C.badSoft }}>{error}</Text>
              ) : (
                <Text style={{ fontSize: 12, color: C.faint }}>
                  Above → <LedName id={leds.above} /> blinks · below → <LedName id={leds.below} /> blinks
                </Text>
              )}
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 12 }}>
                <Text style={{ fontSize: 12, color: C.faint }}>Now</Text>
                <Text style={{ flexShrink: 1, textAlign: 'right', fontSize: 12, color: C.textDim }}>
                  {live == null ? '—' : `${live.toFixed(1)} ${m.unit}`}
                  {cmp && bench != null ? (
                    <Text style={{ color: C.muted }}>
                      {' · '}
                      {cmp === 'equal' ? 'at the benchmark, no LED' : <>{cmp} → <LedName id={cmp === 'above' ? leds.above : leds.below} /></>}
                    </Text>
                  ) : null}
                </Text>
              </View>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
                <Text style={{ fontSize: 12, color: C.faint }}>On the device</Text>
                {reported === undefined ? (
                  <Text style={{ fontSize: 12, color: C.faint }}>waiting for the device…</Text>
                ) : (
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                    <Text style={{ fontSize: 12, color: C.textDim }}>{onDevice == null ? 'not set' : `${onDevice} ${m.unit}`}</Text>
                    {synced ? <CheckCircle2 size={14} color={C.good} /> : <RefreshCw size={14} color={C.warnSoft} />}
                  </View>
                )}
              </View>
            </View>
          );
        })}

        <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10 }}>
          <Button title="Save benchmarks" onPress={save} loading={busy} disabled={!hardwareId || !changed || invalid} />
          {dirty && (
            <Button
              title="Undo changes"
              variant="ghost"
              disabled={busy}
              onPress={() => {
                setEdit(null);
                setResult(null);
              }}
            />
          )}
        </View>
        {result && (
          <View accessibilityLiveRegion="polite" style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            {result.tone === 'good' ? <CheckCircle2 size={14} color={C.goodSoft} /> : result.tone === 'bad' ? <XCircle size={14} color={C.badSoft} /> : null}
            <Text style={{ flexShrink: 1, fontSize: 12, color: result.tone === 'good' ? C.goodSoft : result.tone === 'warn' ? C.warnSoft : C.badSoft }}>{result.text}</Text>
          </View>
        )}
        <Text style={{ fontSize: 12, color: C.faint }}>Leave a box empty to clear that benchmark.</Text>
      </View>
    </Card>
  );
}

function LedName({ id }: { id: string }) {
  const led = ledOf(id);
  return <Text style={{ color: led.color === '#f1f5f9' ? C.text : led.color, fontWeight: '600' }}>● {led.label.replace(' LED', '')}</Text>;
}
