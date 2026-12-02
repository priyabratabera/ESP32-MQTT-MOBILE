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
import Svg, { Circle, Line, Path, Polygon, Rect, Text as SvgText } from 'react-native-svg';
import type { Sample } from '@/lib/device-feed';
import { MONO } from '@/lib/theme';
import { useNow } from '@/lib/time';

type Field = 'temperature' | 'humidity';

const INK = { title: '#1e293b', sub: '#64748b', label: '#64748b', axis: '#cbd5e1', grid: '#eef2f7', legend: '#475569' };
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

function FullScreen({ open, onClose, dark, children }: { open: boolean; onClose: () => void; dark?: boolean; children: ReactNode }) {
  const insets = useSafeAreaInsets();
  return (
    <Modal visible={open} animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <View style={{ flex: 1, backgroundColor: dark ? '#000' : '#e7e9ee', paddingTop: insets.top + 12, paddingBottom: insets.bottom + 12, paddingHorizontal: 12 }}>
        {children}
      </View>
    </Modal>
  );
}

function ExpandButton({ full, onPress, dark }: { full: boolean; onPress: () => void; dark?: boolean }) {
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

export function RealtimeChart(props: { title: string; seriesName: string; unit: string; samples: Sample[]; field: Field; color?: string; windowMs?: number; digits?: number }) {
  const [full, setFull] = useState(false);
  const { height } = useWindowDimensions();
  return (
    <>
      <ChartCard {...props} height={260} full={false} onToggle={() => setFull(true)} />
      <FullScreen open={full} onClose={() => setFull(false)}>
        <ChartCard {...props} height={Math.max(280, height - 260)} full onToggle={() => setFull(false)} />
      </FullScreen>
    </>
  );
}

function ChartCard({
  title, seriesName, unit, samples, field, color = '#3b82c4', windowMs = 120_000, digits = 3, height, full, onToggle,
}: {
  title: string; seriesName: string; unit: string; samples: Sample[]; field: Field; color?: string; windowMs?: number; digits?: number;
  height: number; full: boolean; onToggle: () => void;
}) {
  const now = useNow(1000); // slide the window every second
  const [w, setW] = useState(0);
  const [touchX, setTouchX] = useState<number | null>(null);
  const change = useLastChange(samples, field);
  const fresh = change && now - change.at < 6000;

  const from = now - windowMs;
  const pts = samples.filter((s) => typeof s[field] === 'number' && s.t >= from - 5000);
  const axis = tightAxis(pts.map((s) => s[field] as number));
  const latest = pts[pts.length - 1];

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
    <View style={{ borderRadius: 10, backgroundColor: '#fff', paddingTop: 12, paddingBottom: 6, flex: full ? 1 : undefined }}>
      <ExpandButton full={full} onPress={onToggle} />
      <View style={{ paddingHorizontal: 16, paddingRight: 44 }}>
        <Text style={{ fontSize: 16, fontWeight: '500', color: INK.title }}>{title}</Text>
        <Text style={{ fontSize: 13, color: INK.sub }}>Realtime - last {windowMs >= 60_000 ? `${Math.round(windowMs / 60000)} minutes` : `${windowMs / 1000} seconds`}</Text>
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

            {!pts.length && (
              <SvgText x={L + iw / 2} y={T + ih / 2} fontSize={12} fill={INK.label} textAnchor="middle">
                Waiting for readings…
              </SvgText>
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
                      <Rect x={bx} y={T + 2} width={bw} height={bh} rx={5} fill="#fff" stroke="#cbd5e1" />
                      <SvgText x={bx + 8} y={T + 16} fontSize={10.5} fill="#64748b">{hms(picked.t)}</SvgText>
                      <SvgText x={bx + 8} y={T + 32} fontSize={12.5} fontWeight="bold" fill="#0f172a">
                        {`${(picked[field] as number).toFixed(digits)} ${unit}`}
                      </SvgText>
                    </>
                  );
                })()}
              </>
            )}
          </Svg>
        )}
      </View>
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
  const cells: Array<{ ch: string; dot: boolean }> = [];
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
