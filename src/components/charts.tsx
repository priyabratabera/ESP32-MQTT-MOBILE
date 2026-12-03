import { Power } from 'lucide-react-native';
import { useId, useState } from 'react';
import { ActivityIndicator, Pressable, Text, View, type GestureResponderEvent, type LayoutChangeEvent } from 'react-native';
import Svg, { Circle, Defs, G, Line, LinearGradient, Path, Polyline, RadialGradient, Rect, Stop, Text as SvgText } from 'react-native-svg';
import type { Sample, Switch as SwitchState } from '@/lib/device-feed';
import { AXIS } from '@/lib/palette';
import { C, MONO } from '@/lib/theme';
import type { Range, SeriesPoint } from '@/lib/types';
import { Skeleton } from './ui';

const svgId = (raw: string) => raw.replace(/[^a-zA-Z0-9]/g, '');

function useWidth() {
  const [w, setW] = useState(0);
  return { w, onLayout: (e: LayoutChangeEvent) => setW(Math.round(e.nativeEvent.layout.width)) };
}

function niceTicks(lo: number, hi: number, count = 4) {
  if (lo === hi) {
    lo -= 1;
    hi += 1;
  }
  const raw = (hi - lo) / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((x) => x >= raw) ?? raw;
  const start = Math.floor(lo / step) * step;
  const end = Math.ceil(hi / step) * step;
  const out: number[] = [];
  for (let v = start; v <= end + step / 2; v += step) out.push(Number(v.toFixed(10)));
  return out;
}

/* ------------------------------------------------------------------ */
/*  MetricChart — single-series area chart for aggregated series       */
/* ------------------------------------------------------------------ */

type MetricKey = 'temperature' | 'humidity' | 'co2' | 'pressure' | 'power';

function tickLabel(range: Range, iso: string) {
  const d = new Date(iso);
  if (range === '7d') return d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric' });
  return d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
}

/** Single-series area chart. Touch and drag to read values (replaces the web hover tooltip). */
export function MetricChart({
  data, metric, label, unit, color, range, height = 200, digits = 1,
}: { data: SeriesPoint[] | undefined; metric: MetricKey; label: string; unit: string; color: string; range: Range; height?: number; digits?: number }) {
  const { w, onLayout } = useWidth();
  const gid = svgId(useId());
  const [active, setActive] = useState<number | null>(null);

  if (!data) return <Skeleton height={height} />;
  const pts = data.filter((d) => d[metric] !== null);
  if (!pts.length) {
    return (
      <View style={{ height, alignItems: 'center', justifyContent: 'center' }}>
        <Text style={{ fontSize: 12, color: C.faint }}>No {label.toLowerCase()} data in this range</Text>
      </View>
    );
  }

  const padL = 44, padR = 8, padT = 10, padB = 22;
  const vals = pts.map((p) => p[metric] as number);
  const ticks = niceTicks(Math.min(...vals), Math.max(...vals));
  const lo = ticks[0], hi = ticks[ticks.length - 1];
  const t0 = Date.parse(pts[0].bucket), t1 = Date.parse(pts[pts.length - 1].bucket);
  const iw = Math.max(1, w - padL - padR), ih = height - padT - padB;
  const x = (t: number) => padL + (t1 === t0 ? iw / 2 : ((t - t0) / (t1 - t0)) * iw);
  const y = (v: number) => padT + ih - ((v - lo) / (hi - lo || 1)) * ih;
  const xy = pts.map((p) => [x(Date.parse(p.bucket)), y(p[metric] as number)] as const);
  const line = xy.map(([a, b], i) => `${i ? 'L' : 'M'}${a.toFixed(1)},${b.toFixed(1)}`).join('');
  const area = `${line}L${xy[xy.length - 1][0].toFixed(1)},${padT + ih}L${xy[0][0].toFixed(1)},${padT + ih}Z`;
  const xLabels = [0, Math.floor((pts.length - 1) / 2), pts.length - 1].filter((v, i, a) => a.indexOf(v) === i);

  const pick = (e: GestureResponderEvent) => {
    const px = e.nativeEvent.locationX;
    let best = 0;
    xy.forEach(([a], i) => {
      if (Math.abs(a - px) < Math.abs(xy[best][0] - px)) best = i;
    });
    setActive(best);
  };

  const a = active !== null ? pts[active] : null;
  const fmtV = (v: number) => v.toLocaleString(undefined, { maximumFractionDigits: digits });

  return (
    <View>
      <View style={{ height: 34, justifyContent: 'center' }}>
        {a ? (
          <View>
            <Text style={{ fontSize: 11, color: C.muted }}>
              {new Date(a.bucket).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })} · {a.samples.toLocaleString()} samples
            </Text>
            <Text style={{ fontFamily: MONO, fontSize: 14, fontWeight: '600', color: C.text }}>
              {fmtV(a[metric] as number)} {unit}
            </Text>
          </View>
        ) : (
          <Text style={{ fontSize: 11, color: C.faint }}>Touch the chart to read values</Text>
        )}
      </View>
      <View
        onLayout={onLayout}
        style={{ height }}
        onStartShouldSetResponder={() => true}
        onMoveShouldSetResponder={() => true}
        onResponderTerminationRequest={() => true}
        onResponderGrant={pick}
        onResponderMove={pick}
        onResponderRelease={() => setActive(null)}
        onResponderTerminate={() => setActive(null)}
        accessibilityLabel={`${label} over the last ${range}`}
      >
        {w > 0 && (
          <Svg width={w} height={height}>
            <Defs>
              <LinearGradient id={`f${gid}`} x1="0" y1="0" x2="0" y2="1">
                <Stop offset="0" stopColor={color} stopOpacity={0.28} />
                <Stop offset="1" stopColor={color} stopOpacity={0} />
              </LinearGradient>
            </Defs>
            {ticks.map((t) => (
              <G key={t}>
                <Line x1={padL} x2={w - padR} y1={y(t)} y2={y(t)} stroke={AXIS.grid} />
                <SvgText x={padL - 6} y={y(t) + 3.5} fontSize={10} fill={AXIS.tick} textAnchor="end">{fmtV(t)}</SvgText>
              </G>
            ))}
            {xLabels.map((i, k) => (
              <SvgText key={i} x={xy[i][0]} y={height - 6} fontSize={10} fill={AXIS.tick} textAnchor={k === 0 ? 'start' : k === xLabels.length - 1 ? 'end' : 'middle'}>
                {tickLabel(range, pts[i].bucket)}
              </SvgText>
            ))}
            <Path d={area} fill={`url(#f${gid})`} />
            <Path d={line} fill="none" stroke={color} strokeWidth={2} strokeLinejoin="round" />
            {active !== null && (
              <G>
                <Line x1={xy[active][0]} x2={xy[active][0]} y1={padT} y2={padT + ih} stroke="rgba(226,232,240,0.35)" strokeDasharray="3 3" />
                <Circle cx={xy[active][0]} cy={xy[active][1]} r={4.5} fill={color} stroke={C.surface} strokeWidth={2} />
              </G>
            )}
          </Svg>
        )}
      </View>
    </View>
  );
}

/* ------------------------------------------------------------------ */
/*  Sparkline — session trend from the live feed                        */
/* ------------------------------------------------------------------ */

export function Sparkline({ samples, field, color, height = 44 }: { samples: Sample[]; field: 'temperature' | 'humidity'; color: string; height?: number }) {
  const { w, onLayout } = useWidth();
  const pts = samples.filter((p) => typeof p[field] === 'number');
  if (pts.length < 2) {
    return (
      <View style={{ height, alignItems: 'center', justifyContent: 'center' }}>
        <Text style={{ fontSize: 11, color: C.faint }}>Trend appears after 2+ readings</Text>
      </View>
    );
  }
  const vals = pts.map((p) => p[field] as number);
  const lo = Math.min(...vals), hi = Math.max(...vals), span = hi - lo || 1;
  const t0 = pts[0].t, t1 = pts[pts.length - 1].t || t0 + 1;
  const px = (p: Sample) => ((p.t - t0) / (t1 - t0 || 1)) * (w - 4) + 2;
  const py = (p: Sample) => height - 4 - (((p[field] as number) - lo) / span) * (height - 8);
  // A gap longer than 30 s (device offline) is left empty rather than interpolated.
  const runs: Sample[][] = [];
  pts.forEach((p, i) => {
    if (i === 0 || p.t - pts[i - 1].t > 30_000) runs.push([]);
    runs[runs.length - 1].push(p);
  });
  return (
    <View style={{ height }} onLayout={onLayout}>
      {w > 0 && (
        <Svg width={w} height={height}>
          {runs.map((run, i) => {
            const line = run.map((p) => `${px(p).toFixed(1)},${py(p).toFixed(1)}`).join(' ');
            return (
              <G key={i}>
                <Polyline points={`${px(run[0]).toFixed(1)},${height} ${line} ${px(run[run.length - 1]).toFixed(1)},${height}`} fill={color} fillOpacity={0.12} stroke="none" />
                <Polyline points={line} fill="none" stroke={color} strokeWidth={2} strokeLinejoin="round" />
              </G>
            );
          })}
        </Svg>
      )}
    </View>
  );
}

/* ------------------------------------------------------------------ */
/*  ArcGauge                                                            */
/* ------------------------------------------------------------------ */

const ARC = 240;
const polar = (cx: number, cy: number, r: number, deg: number) => {
  const a = ((deg - 90) * Math.PI) / 180;
  return [cx + r * Math.cos(a), cy + r * Math.sin(a)] as const;
};
const arcPath = (cx: number, cy: number, r: number, from: number, to: number) => {
  const [x0, y0] = polar(cx, cy, r, from);
  const [x1, y1] = polar(cx, cy, r, to);
  return `M${x0} ${y0} A${r} ${r} 0 ${to - from > 180 ? 1 : 0} 1 ${x1} ${y1}`;
};

export function ArcGauge({
  value, min, max, unit, digits = 1, stops, ticks, size = 220,
}: { value?: number; min: number; max: number; unit: string; digits?: number; stops: string[]; ticks: number[]; size?: number }) {
  const id = `g${stops.join('').replace(/#/g, '')}`;
  const start = -ARC / 2;
  const pct = value === undefined ? 0 : Math.min(1, Math.max(0, (value - min) / (max - min)));
  const end = start + ARC * pct;
  const [kx, ky] = polar(100, 100, 78, end);
  return (
    <Svg width={size} height={(size * 170) / 200} viewBox="0 0 200 170">
      <Defs>
        <LinearGradient id={id} x1="0" y1="1" x2="1" y2="0">
          {stops.map((c, i) => (
            <Stop key={c} offset={i / (stops.length - 1)} stopColor={c} />
          ))}
        </LinearGradient>
      </Defs>
      <Path d={arcPath(100, 100, 78, start, start + ARC)} fill="none" stroke="rgba(148,163,184,0.12)" strokeWidth={12} strokeLinecap="round" />
      {value !== undefined && pct > 0.002 && <Path d={arcPath(100, 100, 78, start, end)} fill="none" stroke={`url(#${id})`} strokeWidth={12} strokeLinecap="round" />}
      {ticks.map((t) => {
        const deg = start + (ARC * (t - min)) / (max - min);
        const [x1, y1] = polar(100, 100, 62, deg);
        const [tx, ty] = polar(100, 100, 50, deg);
        return (
          <G key={t}>
            <Circle cx={x1} cy={y1} r={1.2} fill="#475569" />
            <SvgText x={tx} y={ty + 3} textAnchor="middle" fontSize={8} fill="#64748b">{t}</SvgText>
          </G>
        );
      })}
      {value !== undefined && <Circle cx={kx} cy={ky} r={7} fill={C.surface} stroke="#e2e8f0" strokeWidth={2.5} />}
      <SvgText x={100} y={108} textAnchor="middle" fontSize={digits >= 3 ? 25 : 30} fontWeight="600" fill="#f8fafc">
        {value === undefined ? '—' : value.toFixed(digits)}
      </SvgText>
      <SvgText x={100} y={128} textAnchor="middle" fontSize={11} fill="#94a3b8">{unit}</SvgText>
    </Svg>
  );
}

/* ------------------------------------------------------------------ */
/*  Device controls                                                     */
/* ------------------------------------------------------------------ */

export function LedBulb({ color, state }: { color: string; state: SwitchState['state'] }) {
  const on = state === 'on';
  const id = svgId(color);
  return (
    <Svg width={34} height={46} viewBox="0 0 40 52">
      <Defs>
        <RadialGradient id={`led${id}`} cx="40%" cy="35%" r="70%">
          <Stop offset="0" stopColor="#ffffff" stopOpacity={on ? 0.9 : 0.15} />
          <Stop offset="0.35" stopColor={color} stopOpacity={on ? 1 : 0.35} />
          <Stop offset="1" stopColor={color} stopOpacity={on ? 0.85 : 0.15} />
        </RadialGradient>
        <RadialGradient id={`glow${id}`} cx="50%" cy="50%" r="50%">
          <Stop offset="0" stopColor={color} stopOpacity={0.6} />
          <Stop offset="1" stopColor={color} stopOpacity={0} />
        </RadialGradient>
      </Defs>
      {on && <Circle cx={20} cy={16} r={20} fill={`url(#glow${id})`} />}
      <Path d="M8 30 V16 a12 12 0 0 1 24 0 V30 Z" fill={`url(#led${id})`} stroke={color} strokeOpacity={on ? 0.9 : 0.35} />
      <Rect x={6} y={29} width={28} height={4} rx={1} fill="#475569" />
      <Line x1={14} y1={33} x2={14} y2={50} stroke="#94a3b8" strokeWidth={1.6} />
      <Line x1={26} y1={33} x2={26} y2={46} stroke="#94a3b8" strokeWidth={1.6} />
    </Svg>
  );
}

export function PowerControl({ sw, disabled, onToggle }: { sw: SwitchState; disabled: boolean; onToggle: () => void }) {
  const active = sw.state === 'on';
  return (
    <Pressable
      onPress={onToggle}
      disabled={disabled || sw.pending}
      accessibilityRole="button"
      accessibilityLabel={active ? 'Turn device off' : 'Turn device on'}
      accessibilityState={{ disabled: disabled || sw.pending, busy: sw.pending }}
      style={({ pressed }) => ({ alignItems: 'center', gap: 4, maxWidth: 140, opacity: pressed ? 0.8 : 1 })}
    >
      <View
        style={{
          width: 76, height: 76, borderRadius: 38, borderWidth: 2, alignItems: 'center', justifyContent: 'center',
          borderColor: active ? 'rgba(45,212,191,0.7)' : 'rgba(255,255,255,0.15)',
          backgroundColor: active ? 'rgba(20,184,166,0.1)' : 'rgba(255,255,255,0.03)',
          shadowColor: C.brand, shadowOpacity: active ? 0.6 : 0, shadowRadius: 16, shadowOffset: { width: 0, height: 0 },
          opacity: disabled ? 0.5 : 1,
        }}
      >
        {sw.pending ? <ActivityIndicator color={C.brandSoft} /> : <Power size={30} color={active ? C.brandSoft : C.muted} />}
      </View>
      <Text style={{ marginTop: 2, fontSize: 12, fontWeight: '500', color: C.textDim }}>{sw.pending ? 'Sending…' : active ? 'Turn off' : 'Turn on'}</Text>
      <Text style={{ fontSize: 10, letterSpacing: 1, textTransform: 'uppercase', color: active ? C.brandSoft : C.faint }}>
        {sw.state === 'unknown' ? 'state unknown' : active ? 'is on' : 'is off'}
      </Text>
      {sw.error ? <Text style={{ fontSize: 10, lineHeight: 13, color: C.badSoft, textAlign: 'center' }}>{sw.error}</Text> : null}
    </Pressable>
  );
}
