/**
 * Classic dashboard view: white real-time line charts (like the web console's Classic layout) and a
 * black seven-segment "neon" readout with a segmented bar.
 *
 * Tuned to show small changes: the y-axis hugs the data (steps down to 0.01), every reading is drawn
 * as a point, the chart redraws on every message and slides every second, and each change is shown
 * as ▲/▼ with its size.
 */

import { Maximize2, Minimize2 } from 'lucide-react-native';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Modal, Pressable, Text, View, useWindowDimensions, type GestureResponderEvent, type LayoutChangeEvent } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Circle, G, Line, Path, Polygon, Rect, Text as SvgText } from 'react-native-svg';
import type { Sample } from '@/lib/device-feed';
import { MONO } from '@/lib/theme';
import { useNow } from '@/lib/time';

type Field = 'temperature' | 'humidity';

const LIGHT = { title: '#1e293b', sub: '#64748b', label: '#64748b', axis: '#cbd5e1', grid: '#eef2f7', legend: '#475569', bg: '#fff', tipBg: '#fff', tipBorder: '#cbd5e1', tipText: '#0f172a' };
const DARK = { title: '#e2e8f0', sub: '#94a3b8', label: '#94a3b8', axis: 'rgba(148,163,184,0.25)', grid: 'rgba(148,163,184,0.08)', legend: '#cbd5e1', bg: 'rgba(255,255,255,0.015)', tipBg: '#0a1120', tipBorder: 'rgba(255,255,255,0.15)', tipText: '#f1f5f9' };
const INK = LIGHT;
/** Readings further apart than this are a gap (device offline): the line is broken, not joined. */
const GAP_MS = 30_000;

const pad2 = (n: number) => String(n).padStart(2, '0');
const hms = (t: number) => {
  const d = new Date(t);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
};

/**
 * Tight y-axis around the readings. The padding is only 15 % of the range (at least 0.05), and steps
 * go down to 0.01, so a change of 0.1 fills a large part of the chart instead of being a flat line.
 */
export function tightAxis(values: number[]) {
  if (!values.length) return null;
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  const pad = Math.max(0.05, (hi - lo) * 0.15);
  const span = hi - lo + pad * 2;
  const step = [0.01, 0.02, 0.05, 0.1, 0.2, 0.25, 0.5, 1, 2, 5, 10, 20, 25, 50, 100, 200, 500].find((st) => span / st <= 6) ?? 1000;
  const min = Math.floor((lo - pad) / step + 1e-9) * step;
  const max = Math.ceil((hi + pad) / step - 1e-9) * step;
  const decimals = step < 0.1 ? 2 : step < 1 ? 1 : 0;
  return { min: +min.toFixed(4), max: +max.toFixed(4), step, decimals };
}

/** Time-axis label positions: whole multiples of a step that gives about four labels. */
function timeTicks(from: number, to: number) {
  const step = [5, 10, 15, 20, 30, 60, 120, 300, 600, 900, 1800, 3600].map((x) => x * 1000).find((st) => (to - from) / st <= 5) ?? 7_200_000;
  const out: number[] = [];
  for (let t = Math.ceil(from / step) * step; t <= to; t += step) out.push(t);
  return out;
}

/** Change between the last two readings, shown for a few seconds after each message. */
function useLastChange(samples: Sample[], field: Field) {
  const pts = samples.filter((s) => typeof s[field] === 'number');
  const last = pts[pts.length - 1];
  const prev = pts[pts.length - 2];
  return last && prev ? { d: (last[field] as number) - (prev[field] as number), at: last.t } : null;
}

export function ChangeTag({ d, digits, light }: { d: number; digits: number; light?: boolean }) {
  if (Math.abs(d) < 10 ** -(digits + 1)) {
    return <Text style={{ fontFamily: MONO, fontSize: 11, color: light ? '#64748b' : '#94a3b8' }}>= no change</Text>;
  }
  const up = d > 0;
  return (
    <Text style={{ fontFamily: MONO, fontSize: 11, fontWeight: '600', color: up ? (light ? '#e11d48' : '#fda4af') : light ? '#2563eb' : '#93c5fd' }}>
      {up ? '▲ +' : '▼ '}
      {d.toFixed(digits)}
    </Text>
  );
}

/* ------------------------------------------------------------------ */
/*  Full screen                                                         */
/* ------------------------------------------------------------------ */

export function FullScreen({ open, onClose, dark, children }: { open: boolean; onClose: () => void; dark?: boolean; children: ReactNode }) {
  const insets = useSafeAreaInsets();
  return (
    <Modal visible={open} animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <View style={{ flex: 1, backgroundColor: dark ? '#000' : '#e7e9ee', paddingTop: insets.top + 12, paddingBottom: insets.bottom + 12, paddingHorizontal: 12 }}>
        {children}
      </View>
    </Modal>
  );
}

export function ExpandButton({ full, onPress, dark }: { full: boolean; onPress: () => void; dark?: boolean }) {
  const Icon = full ? Minimize2 : Maximize2;
  return (
    <Pressable onPress={onPress} hitSlop={10} accessibilityRole="button" accessibilityLabel={full ? 'Exit full screen' : 'Full screen'} style={{ position: 'absolute', right: 12, top: 12, zIndex: 2, padding: 4 }}>
      <Icon size={18} color={dark ? '#64748b' : '#64748b'} />
    </Pressable>
  );
}

/* ------------------------------------------------------------------ */
/*  Real-time line chart                                                */
/* ------------------------------------------------------------------ */

export function RealtimeChart(props: { title: string; seriesName: string; unit: string; samples: Sample[]; field: Field; color?: string; windowMs?: number; digits?: number; dark?: boolean }) {
  const [full, setFull] = useState(false);
  const { height } = useWindowDimensions();
  return (
    <>
      <ChartCard {...props} height={260} full={false} onToggle={() => setFull(true)} />
      <FullScreen open={full} onClose={() => setFull(false)} dark={props.dark}>
        <ChartCard {...props} height={Math.max(280, height - 260)} full onToggle={() => setFull(false)} />
      </FullScreen>
    </>
  );
}

export function ChartCard({
  title, seriesName, unit, samples, field, color = '#3b82c4', windowMs = 120_000, digits = 3, height, full, onToggle, dark = false, subtitle,
}: {
  title: string; seriesName: string; unit: string; samples: Sample[]; field: Field; color?: string; windowMs?: number; digits?: number;
  height: number; full: boolean;
  /** Omit to hide the full-screen button. */
  onToggle?: () => void;
  /** Dark styling for use inside the dashboard's dark cards. */
  dark?: boolean;
  subtitle?: string;
}) {
  const INK = dark ? DARK : LIGHT;
  const now = useNow(1000); // slide the window every second
  const [w, setW] = useState(0);
  const [touchX, setTouchX] = useState<number | null>(null);
  const change = useLastChange(samples, field);
  const fresh = change && now - change.at < 6000;

  const from = now - windowMs;
  const pts = samples.filter((s) => typeof s[field] === 'number' && s.t >= from - 5000);
  const axis = tightAxis(pts.map((s) => s[field] as number));
  const latest = pts[pts.length - 1];
  // shown over the plot when the window holds no readings (device silent / not reporting this metric)
  const empty = (() => {
    if (pts.some((p) => p.t >= from)) return null;
    const last = [...samples].reverse().find((p) => typeof p[field] === 'number');
    if (!last) return `Waiting for the first ${field} reading…`;
    const mins = Math.floor((now - last.t) / 60_000);
    return `No new ${field} readings for ${mins >= 1 ? `${mins} min` : `${Math.round((now - last.t) / 1000)} s`}. Last: ${(last[field] as number).toFixed(digits)} at ${hms(last.t)}`;
  })();

  const L = 46, R = 14, T = 8, B = 26;
  const iw = Math.max(1, w - L - R);
  const ih = height - T - B;
  const x = (t: number) => L + ((t - from) / windowMs) * iw;
  const y = (v: number) => (axis ? T + (1 - (v - axis.min) / (axis.max - axis.min)) * ih : T + ih / 2);

  // line split at gaps; area under each segment
  const segments: Sample[][] = [];
  pts.forEach((s, i) => {
    if (i === 0 || s.t - pts[i - 1].t > GAP_MS) segments.push([]);
    segments[segments.length - 1].push(s);
  });
  const clipX = (t: number) => Math.max(L, Math.min(L + iw, x(t)));
  const linePath = segments.map((seg) => seg.map((s, i) => `${i ? 'L' : 'M'}${clipX(s.t).toFixed(1)},${y(s[field] as number).toFixed(1)}`).join(' ')).join(' ');
  const areas = segments.map((seg) => `${seg.map((s) => `${clipX(s.t).toFixed(1)},${y(s[field] as number).toFixed(1)}`).join(' ')} ${clipX(seg[seg.length - 1].t).toFixed(1)},${T + ih} ${clipX(seg[0].t).toFixed(1)},${T + ih}`);
  const showDots = pts.length <= 180;

  const yTicks: number[] = [];
  if (axis) for (let v = axis.min; v <= axis.max + axis.step / 2; v += axis.step) yTicks.push(+v.toFixed(4));

  // touch: nearest reading to the finger
  const picked = touchX !== null && pts.length ? pts.reduce((a, b) => (Math.abs(x(b.t) - touchX) < Math.abs(x(a.t) - touchX) ? b : a)) : null;
  const onTouch = (e: GestureResponderEvent) => setTouchX(e.nativeEvent.locationX);

  return (
    <View style={{ borderRadius: 10, backgroundColor: INK.bg, paddingTop: 12, paddingBottom: 6, flex: full ? 1 : undefined }}>
      {onToggle && <ExpandButton full={full} onPress={onToggle} />}
      <View style={{ paddingHorizontal: 16, paddingRight: onToggle ? 44 : 16 }}>
        <Text style={{ fontSize: 16, fontWeight: '500', color: INK.title }}>{title}</Text>
        <Text style={{ fontSize: 13, color: INK.sub }}>{subtitle ?? `Realtime - last ${windowMs >= 60_000 ? `${Math.round(windowMs / 60000)} minutes` : `${windowMs / 1000} seconds`}`}</Text>
      </View>

      {/* legend + latest value */}
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, marginTop: 10, flexWrap: 'wrap', paddingHorizontal: 12 }}>
        <View style={{ width: 30, height: 10, backgroundColor: color, borderRadius: 1 }} />
        <Text style={{ fontSize: 12, color: INK.legend }}>{seriesName}</Text>
        {latest && (
          <Text style={{ fontFamily: MONO, fontSize: 12, fontWeight: '700', color: INK.title }}>
            {(latest[field] as number).toFixed(digits)}
          </Text>
        )}
        {fresh && change && <ChangeTag d={change.d} digits={digits} light />}
      </View>

      <View
        style={{ height, marginTop: 4, flex: full ? 1 : undefined }}
        onLayout={(e: LayoutChangeEvent) => setW(Math.round(e.nativeEvent.layout.width))}
        onStartShouldSetResponder={() => true}
        onMoveShouldSetResponder={() => true}
        onResponderGrant={onTouch}
        onResponderMove={onTouch}
        onResponderRelease={() => setTouchX(null)}
        onResponderTerminate={() => setTouchX(null)}
        accessible
        accessibilityLabel={`${title} over the last ${Math.round(windowMs / 60000)} minutes${latest ? `, latest ${(latest[field] as number).toFixed(digits)} ${unit}` : ''}`}
      >
        {w > 0 && (
          <Svg width={w} height={height}>
            {/* grid */}
            {yTicks.map((v) => (
              <Line key={`y${v}`} x1={L} x2={L + iw} y1={y(v)} y2={y(v)} stroke={INK.grid} strokeWidth={1} />
            ))}
            {timeTicks(from, now).map((t) => (
              <Line key={`x${t}`} x1={x(t)} x2={x(t)} y1={T} y2={T + ih} stroke={INK.grid} strokeWidth={1} />
            ))}
            <Line x1={L} x2={L} y1={T} y2={T + ih} stroke={INK.axis} strokeWidth={1} />
            <Line x1={L} x2={L + iw} y1={T + ih} y2={T + ih} stroke={INK.axis} strokeWidth={1} />

            {/* labels */}
            {yTicks.map((v) => (
              <SvgText key={`yl${v}`} x={L - 6} y={y(v) + 4} fontSize={11} fill={INK.label} textAnchor="end">
                {v.toFixed(axis?.decimals ?? 1)}
              </SvgText>
            ))}
            {timeTicks(from, now).map((t) => (
              <SvgText key={`xl${t}`} x={x(t)} y={T + ih + 17} fontSize={10.5} fill={INK.label} textAnchor="middle">
                {hms(t)}
              </SvgText>
            ))}

            {/* series */}
            {areas.map((a, i) => (
              <Polygon key={i} points={a} fill={color} fillOpacity={0.08} />
            ))}
            {linePath ? <Path d={linePath} stroke={color} strokeWidth={2} fill="none" strokeLinejoin="round" /> : null}
            {showDots &&
              pts.map((s) => (x(s.t) >= L ? <Circle key={s.t} cx={x(s.t)} cy={y(s[field] as number)} r={2.2} fill="#fff" stroke={color} strokeWidth={1.4} /> : null))}
            {latest && x(latest.t) >= L && (
              <>
                <Circle cx={x(latest.t)} cy={y(latest[field] as number)} r={7} fill={color} fillOpacity={0.2} />
                <Circle cx={x(latest.t)} cy={y(latest[field] as number)} r={3.6} fill={color} />
              </>
            )}

            {/* touch read-out */}
            {picked && (
              <>
                <Line x1={x(picked.t)} x2={x(picked.t)} y1={T} y2={T + ih} stroke="#94a3b8" strokeDasharray="4 3" />
                <Circle cx={x(picked.t)} cy={y(picked[field] as number)} r={4.5} fill={color} stroke="#fff" strokeWidth={1.5} />
                {(() => {
                  const bw = 112, bh = 38;
                  const bx = Math.min(L + iw - bw, Math.max(L, x(picked.t) - bw / 2));
                  return (
                    <>
                      <Rect x={bx} y={T + 2} width={bw} height={bh} rx={5} fill={INK.tipBg} stroke={INK.tipBorder} />
                      <SvgText x={bx + 8} y={T + 16} fontSize={10.5} fill={INK.label}>{hms(picked.t)}</SvgText>
                      <SvgText x={bx + 8} y={T + 32} fontSize={12.5} fontWeight="bold" fill={INK.tipText}>
                        {`${(picked[field] as number).toFixed(digits)} ${unit}`}
                      </SvgText>
                    </>
                  );
                })()}
              </>
            )}
          </Svg>
        )}
        {empty && <EmptyOverlay text={empty} dark={dark} />}
      </View>
    </View>
  );
}

function EmptyOverlay({ text, dark }: { text: string; dark?: boolean }) {
  return (
    <View pointerEvents="none" accessibilityRole="text" style={{ position: 'absolute', top: 0, bottom: 0, left: 0, right: 0, alignItems: 'center', justifyContent: 'center', padding: 20 }}>
      <Text
        style={{
          maxWidth: 300, textAlign: 'center', fontSize: 12.5, lineHeight: 17, borderRadius: 6, paddingHorizontal: 12, paddingVertical: 8, overflow: 'hidden',
          color: dark ? '#cbd5e1' : '#475569', backgroundColor: dark ? 'rgba(10,17,32,0.85)' : '#f8fafc', borderWidth: dark ? 0 : 1, borderColor: '#e2e8f0',
        }}
      >
        {text}
      </Text>
    </View>
  );
}

/* ------------------------------------------------------------------ */
/*  Seven-segment digits                                                */
/* ------------------------------------------------------------------ */

const SEGMENTS: Record<string, string> = {
  '0': 'abcdef', '1': 'bc', '2': 'abged', '3': 'abgcd', '4': 'fgbc', '5': 'afgcd', '6': 'afgedc', '7': 'abc', '8': 'abcdefg', '9': 'abcdfg', '-': 'g', ' ': '',
};
// segment polygons in a 12 × 22 cell
const SEG_PATH: Record<string, string> = {
  a: 'M2.2 1 H9.8 L8.6 2.4 H3.4 Z',
  b: 'M10.2 1.4 V10.2 L9 9.2 V2.6 Z',
  c: 'M10.2 11.8 V20.6 L9 19.4 V12.8 Z',
  d: 'M2.2 21 H9.8 L8.6 19.6 H3.4 Z',
  e: 'M1.8 11.8 V20.6 L3 19.4 V12.8 Z',
  f: 'M1.8 1.4 V10.2 L3 9.2 V2.6 Z',
  g: 'M2.4 11 L3.4 10.2 H8.6 L9.6 11 L8.6 11.8 H3.4 Z',
};

export function SevenSegment({ text, color, height = 40, ghost = true }: { text: string; color: string; height?: number; ghost?: boolean }) {
  const cells: { ch: string; dot: boolean }[] = [];
  for (const ch of text) {
    if (ch === '.' && cells.length) cells[cells.length - 1].dot = true;
    else cells.push({ ch, dot: false });
  }
  const w = cells.length * 13 + 3;
  return (
    <Svg viewBox={`0 0 ${w} 22`} width={(height / 22) * w} height={height}>
      {cells.map((cell, i) => {
        const on = SEGMENTS[cell.ch] ?? '';
        return Object.entries(SEG_PATH)
          .map(([k, d]) =>
            on.includes(k) ? (
              <Path key={`${i}${k}`} d={d} fill={color} transform={`translate(${i * 13 + 2} 0)`} />
            ) : ghost ? (
              <Path key={`${i}${k}`} d={d} fill={color} opacity={0.08} transform={`translate(${i * 13 + 2} 0)`} />
            ) : null,
          )
          .concat(
            <Rect key={`${i}dot`} x={i * 13 + 12.9} y={19.2} width={2.2} height={2.2} rx={0.3} fill={color} opacity={cell.dot ? 1 : ghost ? 0.08 : 0} />,
          );
      })}
    </Svg>
  );
}

/* ------------------------------------------------------------------ */
/*  Neon segmented bar                                                  */
/* ------------------------------------------------------------------ */

const BARS = 40;
const CYAN = '#67e8f9';

/**
 * AUTO range: a narrow window around recent readings (at least `minSpan` wide) so small changes move
 * the bar visibly. It only moves when the value nears an edge, so the scale doesn't jump on every message.
 */
function useAutoRange(values: number[], current: number | undefined, minSpan: number, bounds: [number, number]) {
  const [range, setRange] = useState<[number, number] | null>(null);
  const all = current === undefined ? values : [...values, current];
  if (!all.length) return null;
  const lo = Math.min(...all);
  const hi = Math.max(...all);
  const margin = (range ? range[1] - range[0] : minSpan) * 0.12;
  if (!range || lo < range[0] + margin || hi > range[1] - margin || range[1] - range[0] > Math.max(minSpan, (hi - lo) * 3)) {
    const span = Math.max(minSpan, (hi - lo) * 1.6);
    const mid = (lo + hi) / 2;
    const q = span < 2 ? 0.1 : 1; // snap edges to tenths for narrow windows
    let a = Math.floor((mid - span / 2) / q) * q;
    let b = Math.ceil((mid + span / 2) / q) * q;
    if (a < bounds[0]) [a, b] = [bounds[0], bounds[0] + (b - a)];
    if (b > bounds[1]) [a, b] = [bounds[1] - (b - a), bounds[1]];
    const next: [number, number] = [+a.toFixed(2), +b.toFixed(2)];
    // adjust state while rendering (React's "derive from previous render" pattern)
    if (!range || next[0] !== range[0] || next[1] !== range[1]) setRange(next);
    return next;
  }
  return range;
}

export function NeonBar({
  label, value, min, max, fill, digits = 3, history = [], minSpan, updatedAt,
}: {
  label: string; value?: number; min: number; max: number; fill: [string, string]; digits?: number; history?: number[]; minSpan: number; updatedAt?: number;
}) {
  const [mode, setMode] = useState<'auto' | 'full'>('auto');
  const auto = useAutoRange(history, value, minSpan, [min, max]);
  const [lo, hi] = mode === 'auto' && auto ? auto : [min, max];
  const exact = value === undefined ? 0 : Math.min(1, Math.max(0, (value - lo) / (hi - lo))) * BARS;
  const lit = Math.floor(exact);
  const partial = exact - lit;

  // change marker + flash on every new message
  const prev = useRef<{ v?: number; at?: number }>({});
  const [delta, setDelta] = useState<{ d: number; key: number } | null>(null);
  const [flash, setFlash] = useState(false);
  useEffect(() => {
    if (updatedAt === undefined || updatedAt === prev.current.at) return;
    const before = prev.current.v;
    prev.current = { v: value, at: updatedAt };
    if (before !== undefined && value !== undefined) setDelta({ d: value - before, key: updatedAt });
    setFlash(true);
    const t = setTimeout(() => setFlash(false), 450);
    return () => clearTimeout(t);
  }, [updatedAt, value]);
  useEffect(() => {
    if (!delta) return;
    const t = setTimeout(() => setDelta(null), 4000);
    return () => clearTimeout(t);
  }, [delta]);

  const scale = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));

  return (
    <View style={{ borderRadius: 10, backgroundColor: '#000', padding: 14, gap: 10 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
        <Text style={{ fontFamily: MONO, fontSize: 13, fontWeight: '700', letterSpacing: 1.5, color: CYAN, textShadowColor: CYAN, textShadowRadius: 8 }}>{label.toUpperCase()}</Text>
        <Pressable
          onPress={() => setMode((m) => (m === 'auto' ? 'full' : 'auto'))}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel={`Scale: ${mode === 'auto' ? 'auto range' : 'full range'}. Tap to switch`}
          style={{ borderWidth: 1, borderColor: `${CYAN}55`, borderRadius: 4, paddingHorizontal: 6, paddingVertical: 2 }}
        >
          <Text style={{ fontFamily: MONO, fontSize: 10, fontWeight: '700', letterSpacing: 1.5, color: CYAN }}>{mode === 'auto' ? 'AUTO' : 'FULL'}</Text>
        </Pressable>
      </View>

      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10, minHeight: 44 }}>
        <SevenSegment text={value === undefined ? '--.---' : value.toFixed(digits)} color={flash ? '#ffffff' : CYAN} height={38} />
        {delta && <ChangeTag d={delta.d} digits={digits} />}
      </View>

      {/* horizontal segmented bar */}
      <View accessible accessibilityRole="progressbar" accessibilityLabel={`${label} ${value ?? 'no reading'}, scale ${lo} to ${hi}`} style={{ flexDirection: 'row', gap: 2, height: 22 }}>
        {Array.from({ length: BARS }).map((_, i) => {
          const tone = i / BARS < 0.5 ? fill[0] : fill[1];
          const level = i < lit ? 1 : i === lit ? partial : 0;
          const isTop = level > 0 && (i === lit || (i === lit - 1 && partial === 0));
          return (
            <View key={i} style={{ flex: 1, borderRadius: 1, backgroundColor: `${fill[1]}22` }}>
              <View style={{ position: 'absolute', top: 0, bottom: 0, left: 0, right: 0, borderRadius: 1, backgroundColor: isTop && flash ? '#ffffff' : tone, opacity: level }} />
            </View>
          );
        })}
      </View>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
        <SevenSegment text={scale(lo)} color={CYAN} height={14} ghost={false} />
        <SevenSegment text={scale(hi)} color={CYAN} height={14} ghost={false} />
      </View>
    </View>
  );
}

/* ------------------------------------------------------------------ */
/*  Temperature + humidity together (two linked panels, one time axis) */
/* ------------------------------------------------------------------ */

/**
 * Fine-grained y-axis for spotting small changes: the scale hugs the data with a little headroom,
 * down to the sensor's resolution (DHT22: 0.1 °C / 0.1 %).
 */
function fineAxis(values: number[], resolution: number) {
  if (!values.length) return null;
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  const pad = Math.max(resolution * 1.5, (hi - lo) * 0.12);
  const span = hi - lo + pad * 2;
  const step = [0.01, 0.02, 0.05, 0.1, 0.2, 0.25, 0.5, 1, 2, 5, 10, 20].find((st) => span / st <= 5) ?? 50;
  const min = Math.floor((lo - pad) / step + 1e-9) * step;
  const max = Math.ceil((hi + pad) / step - 1e-9) * step;
  const decimals = step < 0.1 ? 2 : step < 1 ? 1 : 0;
  return { min: +min.toFixed(4), max: +max.toFixed(4), step, decimals };
}

const COMBINED = [
  { field: 'temperature' as const, label: 'Temperature', unit: '°C', color: '#d9480f', resolution: 0.1 },
  { field: 'humidity' as const, label: 'Humidity', unit: '%', color: '#1c7ed6', resolution: 0.1 },
];
const COMBINED_WINDOWS = [
  { ms: 2 * 60_000, label: '2 min' },
  { ms: 10 * 60_000, label: '10 min' },
  { ms: 30 * 60_000, label: '30 min' },
];

/**
 * Temperature and humidity in one chart: two stacked panels that share the time axis and the touch
 * crosshair, so a change in one can be read against the other at the same moment. Each panel keeps its
 * own unit and a scale fitted tightly to the data (no dual y-axis on one plot).
 */
export function CombinedRealtimeChart({ samples, digits = 2 }: { samples: Sample[]; digits?: number }) {
  const [full, setFull] = useState(false);
  const [windowMs, setWindowMs] = useState(COMBINED_WINDOWS[1].ms);
  const { height } = useWindowDimensions();
  const common = { samples, digits, windowMs, onWindow: setWindowMs };
  return (
    <>
      <CombinedCard {...common} plotHeight={340} full={false} onToggle={() => setFull(true)} />
      <FullScreen open={full} onClose={() => setFull(false)}>
        <CombinedCard {...common} plotHeight={Math.max(320, height - 330)} full onToggle={() => setFull(false)} />
      </FullScreen>
    </>
  );
}

function CombinedCard({
  samples, digits, windowMs, onWindow, plotHeight, full, onToggle,
}: { samples: Sample[]; digits: number; windowMs: number; onWindow: (ms: number) => void; plotHeight: number; full: boolean; onToggle: () => void }) {
  const now = useNow(1000);
  const [w, setW] = useState(0);
  const [touchX, setTouchX] = useState<number | null>(null);
  const from = now - windowMs;
  const inRange = samples.filter((s) => s.t >= from - 5000);

  const L = 50, R = 14, T = 20, B = 24, GAP = 26;
  const iw = Math.max(1, w - L - R);
  const ph = (plotHeight - T - B - GAP) / 2; // height of each panel
  const x = (t: number) => L + ((t - from) / windowMs) * iw;
  const clipX = (t: number) => Math.max(L, Math.min(L + iw, x(t)));

  const panels = COMBINED.map((m, i) => {
    const pts = inRange.filter((s) => typeof s[m.field] === 'number');
    const axis = fineAxis(pts.map((s) => s[m.field] as number), m.resolution);
    const top = T + i * (ph + GAP);
    const y = (v: number) => (axis ? top + (1 - (v - axis.min) / (axis.max - axis.min)) * ph : top + ph / 2);
    const segs: Sample[][] = [];
    pts.forEach((s, k) => {
      if (k === 0 || s.t - pts[k - 1].t > GAP_MS) segs.push([]);
      segs[segs.length - 1].push(s);
    });
    const line = segs.map((seg) => seg.map((s, k) => `${k ? 'L' : 'M'}${clipX(s.t).toFixed(1)},${y(s[m.field] as number).toFixed(1)}`).join(' ')).join(' ');
    const areas = segs.map((seg) => `${seg.map((s) => `${clipX(s.t).toFixed(1)},${y(s[m.field] as number).toFixed(1)}`).join(' ')} ${clipX(seg[seg.length - 1].t).toFixed(1)},${top + ph} ${clipX(seg[0].t).toFixed(1)},${top + ph}`);
    const vals = pts.filter((s) => s.t >= from).map((s) => s[m.field] as number);
    const st = vals.length ? { now: vals[vals.length - 1], min: Math.min(...vals), max: Math.max(...vals), delta: vals[vals.length - 1] - vals[0] } : null;
    const ticks: number[] = [];
    if (axis) for (let v = axis.min; v <= axis.max + axis.step / 2; v += axis.step) ticks.push(+v.toFixed(4));
    return { m, pts, axis, top, y, line, areas, st, ticks };
  });

  const empty = panels.every((p) => !p.st)
    ? samples.length
      ? `No readings in the last ${COMBINED_WINDOWS.find((o) => o.ms === windowMs)?.label}. Last at ${hms(samples[samples.length - 1].t)}`
      : 'Waiting for the first reading…'
    : null;

  // touch: the reading nearest the finger, so both values come from the same moment
  const picked = (() => {
    if (touchX === null || !inRange.length) return null;
    const t = from + ((touchX - L) / iw) * windowMs;
    let best: Sample | null = null;
    for (const s of inRange) if (!best || Math.abs(s.t - t) < Math.abs(best.t - t)) best = s;
    return best && Math.abs(best.t - t) <= GAP_MS ? best : null;
  })();
  const onTouch = (e: GestureResponderEvent) => setTouchX(e.nativeEvent.locationX);
  const ticksX = timeTicks(from, now);

  return (
    <View style={{ borderRadius: 10, backgroundColor: '#fff', paddingTop: 12, paddingBottom: 6, flex: full ? 1 : undefined }}>
      <ExpandButton full={full} onPress={onToggle} />
      <View style={{ paddingHorizontal: 16, paddingRight: 44 }}>
        <Text style={{ fontSize: 16, fontWeight: '500', color: INK.title }}>Temperature &amp; Humidity</Text>
        <Text style={{ fontSize: 13, color: INK.sub }}>Realtime · shared time axis · scales fitted to the data so small changes show</Text>
      </View>

      <View style={{ flexDirection: 'row', gap: 8, paddingHorizontal: 12, marginTop: 10 }} accessibilityLiveRegion="polite">
        {panels.map(({ m, st }) => (
          <View key={m.field} style={{ flex: 1, borderRadius: 6, borderWidth: 1, borderColor: '#e2e8f0', backgroundColor: '#f8fafc', paddingHorizontal: 10, paddingVertical: 6 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
              <View style={{ width: 12, height: 3, borderRadius: 2, backgroundColor: m.color }} />
              <Text style={{ fontSize: 11, color: INK.sub }}>{m.label}</Text>
            </View>
            <Text style={{ fontFamily: MONO, fontSize: 15, fontWeight: '600', color: INK.title }}>
              {st ? st.now.toFixed(digits) : '—'} <Text style={{ fontSize: 11, fontWeight: '400', color: INK.sub }}>{m.unit}</Text>
            </Text>
            <Text style={{ fontFamily: MONO, fontSize: 10, color: INK.sub }} numberOfLines={1}>
              {st ? `Δ ${st.delta > 0 ? '+' : ''}${st.delta.toFixed(digits)} · range ${(st.max - st.min).toFixed(digits)}` : 'no data'}
            </Text>
          </View>
        ))}
      </View>

      <View style={{ flexDirection: 'row', alignSelf: 'flex-end', marginTop: 8, marginRight: 12, borderRadius: 6, backgroundColor: '#f1f5f9', padding: 2 }} accessibilityRole="radiogroup" accessibilityLabel="Time window">
        {COMBINED_WINDOWS.map((o) => {
          const on = o.ms === windowMs;
          return (
            <Pressable
              key={o.ms}
              onPress={() => onWindow(o.ms)}
              accessibilityRole="radio"
              accessibilityState={{ selected: on }}
              hitSlop={4}
              style={{ borderRadius: 4, paddingHorizontal: 10, paddingVertical: 4, backgroundColor: on ? '#fff' : 'transparent' }}
            >
              <Text style={{ fontSize: 12, fontWeight: on ? '600' : '400', color: on ? INK.title : INK.sub }}>{o.label}</Text>
            </Pressable>
          );
        })}
      </View>

      <View
        style={{ height: plotHeight, marginTop: 4, flex: full ? 1 : undefined }}
        onLayout={(e: LayoutChangeEvent) => setW(Math.round(e.nativeEvent.layout.width))}
        onStartShouldSetResponder={() => true}
        onMoveShouldSetResponder={() => true}
        onResponderGrant={onTouch}
        onResponderMove={onTouch}
        onResponderRelease={() => setTouchX(null)}
        onResponderTerminate={() => setTouchX(null)}
        accessible
        accessibilityLabel={`Temperature and humidity over the last ${COMBINED_WINDOWS.find((o) => o.ms === windowMs)?.label}${panels[0].st ? `: temperature ${panels[0].st.now.toFixed(digits)} °C` : ''}${panels[1].st ? `, humidity ${panels[1].st.now.toFixed(digits)} %` : ''}`}
      >
        {w > 0 && (
          <Svg width={w} height={plotHeight}>
            {panels.map(({ m, axis, top, y, line, areas, pts, st, ticks }, i) => (
              <G key={m.field}>
                {/* panel name */}
                <SvgText x={L} y={top - 6} fontSize={11} fontWeight="500" fill="#334155">{`${m.label} (${m.unit})`}</SvgText>
                {ticks.map((v) => (
                  <G key={v}>
                    <Line x1={L} x2={L + iw} y1={y(v)} y2={y(v)} stroke={INK.grid} />
                    <SvgText x={L - 6} y={y(v) + 4} fontSize={10.5} fill={INK.label} textAnchor="end">{v.toFixed(axis?.decimals ?? 1)}</SvgText>
                  </G>
                ))}
                {ticksX.map((t) => (
                  <Line key={t} x1={x(t)} x2={x(t)} y1={top} y2={top + ph} stroke={INK.grid} />
                ))}
                <Line x1={L} x2={L} y1={top} y2={top + ph} stroke={INK.axis} />
                <Line x1={L} x2={L + iw} y1={top + ph} y2={top + ph} stroke={INK.axis} />
                {areas.map((a, k) => <Polygon key={k} points={a} fill={m.color} fillOpacity={0.07} />)}
                {line ? <Path d={line} stroke={m.color} strokeWidth={2} fill="none" strokeLinejoin="round" /> : null}
                {pts.length <= 150 &&
                  pts.map((s) => (x(s.t) >= L ? <Circle key={s.t} cx={x(s.t)} cy={y(s[m.field] as number)} r={2.2} fill={m.color} stroke="#fff" strokeWidth={1} /> : null))}
                {/* min / max mark lines */}
                {st && st.max !== st.min &&
                  ([['max', st.max, -4], ['min', st.min, 12]] as const).map(([name, v, dy]) => (
                    <G key={name}>
                      <Line x1={L} x2={L + iw} y1={y(v)} y2={y(v)} stroke={m.color} strokeOpacity={0.45} strokeDasharray="4 3" />
                      <SvgText x={L + iw - 4} y={y(v) + dy} fontSize={10} fill={INK.label} textAnchor="end">{`${name} ${v.toFixed(digits)}`}</SvgText>
                    </G>
                  ))}
                {i === panels.length - 1 &&
                  ticksX.map((t) => (
                    <SvgText key={`l${t}`} x={x(t)} y={top + ph + 16} fontSize={10.5} fill={INK.label} textAnchor="middle">{hms(t)}</SvgText>
                  ))}
              </G>
            ))}

            {picked && (
              <>
                <Line x1={x(picked.t)} x2={x(picked.t)} y1={T} y2={T + 2 * ph + GAP} stroke="#94a3b8" strokeDasharray="4 3" />
                {panels.map(({ m, y }) =>
                  typeof picked[m.field] === 'number' ? <Circle key={m.field} cx={x(picked.t)} cy={y(picked[m.field] as number)} r={4.5} fill={m.color} stroke="#fff" strokeWidth={1.5} /> : null,
                )}
                {(() => {
                  const bw = 150, bh = 54;
                  const bx = Math.min(L + iw - bw, Math.max(L, x(picked.t) - bw / 2));
                  const by = T + ph + GAP / 2 - bh / 2;
                  return (
                    <G>
                      <Rect x={bx} y={by} width={bw} height={bh} rx={5} fill="#fff" stroke="#cbd5e1" />
                      <SvgText x={bx + 8} y={by + 15} fontSize={10.5} fill="#64748b">{hms(picked.t)}</SvgText>
                      {COMBINED.map((m, k) => {
                        const v = picked[m.field];
                        return (
                          <G key={m.field}>
                            <Rect x={bx + 8} y={by + 25 + k * 15} width={10} height={3} rx={1.5} fill={m.color} />
                            <SvgText x={bx + 24} y={by + 30 + k * 15} fontSize={11} fill="#475569">{m.label}</SvgText>
                            <SvgText x={bx + bw - 8} y={by + 30 + k * 15} fontSize={11.5} fontWeight="bold" fill="#0f172a" textAnchor="end">
                              {`${typeof v === 'number' ? v.toFixed(digits) : '—'} ${m.unit}`}
                            </SvgText>
                          </G>
                        );
                      })}
                    </G>
                  );
                })()}
              </>
            )}
          </Svg>
        )}
        {empty && <EmptyOverlay text={empty} />}
      </View>
    </View>
  );
}
