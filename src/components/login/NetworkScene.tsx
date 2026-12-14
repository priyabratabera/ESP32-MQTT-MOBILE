/**
 * Interactive network topology from the web console's sign-in page: ESP32 sensor nodes → edge
 * gateway → LEO satellites → cloud → operator console, around a real-time Earth with live satellites.
 *
 * The web version animates with SVG SMIL / CSS, which React Native SVG does not support. Here the
 * drawing is static SVG and the motion (data packets along each link, satellites on their orbits,
 * the location pulse) runs on native-driver Animated views placed over it. Tap a node to inspect its
 * links (the web version also reacts to hover); tap anywhere else to release.
 */
import { useEffect, useMemo, useState } from 'react';
import { AccessibilityInfo, Animated, Easing, Text, View, useWindowDimensions } from 'react-native';
import Svg, { Circle, Defs, Ellipse, G, Line, LinearGradient, Path, Polyline, Rect, Stop, Text as SvgText } from 'react-native-svg';
import { C as T, MONO } from '@/lib/theme';
import Globe from './Globe';
import type { SatPick } from './RealSatellites';

/* ------------------------------------------------------------------ */
/*  Scene model (identical to the web console)                         */
/* ------------------------------------------------------------------ */

type NodeKind = 'satellite' | 'station' | 'server' | 'laptop' | 'esp32';
type SensorKind = 'temp' | 'humidity' | 'air' | 'power';

interface SceneNode { id: string; kind: NodeKind; x: number; y: number; label: string; role: string; sensor?: SensorKind; scale?: number }
interface SceneLink { id: string; from: string; to: string; d: string; color: string; speed: number; dashed?: boolean; label?: string }

const C = { teal: '#2dd4bf', tealSoft: '#5eead4', gold: '#e9c46a', green: '#34d399', slate: '#64748b' };
const W = 900;
const H = 700;
const GLOBE = { cx: 455, cy: 430, r: 150 };

const NODES: SceneNode[] = [
  { id: 'sat1', kind: 'satellite', x: 215, y: 175, label: 'SAT-03', role: 'LEO uplink satellite', scale: 0.62 },
  { id: 'sat', kind: 'satellite', x: 455, y: 108, label: 'LEO Relay SAT-07', role: 'Constellation relay hub' },
  { id: 'sat2', kind: 'satellite', x: 700, y: 172, label: 'SAT-11', role: 'LEO downlink satellite', scale: 0.62 },
  { id: 'gw', kind: 'station', x: 190, y: 352, label: 'Edge Gateway', role: 'Ground station · LoRa/Wi-Fi bridge' },
  { id: 'srv', kind: 'server', x: 735, y: 340, label: 'SensorOps Cloud', role: 'NestJS API · PostgreSQL' },
  { id: 'lap', kind: 'laptop', x: 700, y: 590, label: 'Operator Console', role: 'Next.js dashboard' },
  { id: 'e1', kind: 'esp32', x: 92, y: 540, label: 'ESP32-NODE-1', role: 'Climate sensor node', sensor: 'temp' },
  { id: 'e2', kind: 'esp32', x: 222, y: 618, label: 'ESP32-NODE-2', role: 'Air-quality sensor node', sensor: 'air' },
  { id: 'e3', kind: 'esp32', x: 372, y: 600, label: 'ESP32-NODE-3', role: 'Humidity sensor node', sensor: 'humidity' },
  { id: 'e4', kind: 'esp32', x: 500, y: 655, label: 'ESP32-NODE-4', role: 'Power meter node', sensor: 'power' },
];
const NODE_BY_ID = Object.fromEntries(NODES.map((n) => [n.id, n]));

const LINKS: SceneLink[] = [
  { id: 'l-e1', from: 'e1', to: 'gw', d: 'M92 520 C 100 440, 150 410, 182 385', color: C.teal, speed: 2.4, label: 'Wi-Fi' },
  { id: 'l-e2', from: 'e2', to: 'gw', d: 'M222 598 C 230 500, 205 440, 192 392', color: C.teal, speed: 2.8, label: 'Wi-Fi' },
  { id: 'l-e3', from: 'e3', to: 'gw', d: 'M372 580 C 340 480, 260 420, 210 382', color: C.teal, speed: 3.1, label: 'Wi-Fi' },
  { id: 'l-e4', from: 'e4', to: 'srv', d: 'M520 640 C 600 600, 660 470, 712 410', color: C.tealSoft, speed: 3.6, dashed: true, label: 'Wi-Fi / MQTT' },
  { id: 'l-up', from: 'gw', to: 'sat1', d: 'M196 314 C 180 270, 190 232, 208 204', color: C.gold, speed: 2.2, label: 'Uplink' },
  { id: 'l-isl1', from: 'sat1', to: 'sat', d: 'M262 158 C 320 122, 370 110, 408 108', color: C.gold, speed: 2.6, dashed: true, label: 'Laser crosslink' },
  { id: 'l-isl2', from: 'sat', to: 'sat2', d: 'M502 108 C 560 110, 615 130, 652 155', color: C.gold, speed: 2.6, dashed: true, label: 'Laser crosslink' },
  { id: 'l-down', from: 'sat2', to: 'srv', d: 'M708 204 C 724 226, 734 246, 736 266', color: C.gold, speed: 2.0, label: 'Downlink' },
  { id: 'l-fiber', from: 'gw', to: 'srv', d: 'M232 360 C 380 430, 560 430, 690 360', color: C.slate, speed: 4.2, dashed: true, label: 'Fiber failover' },
  { id: 'l-ui', from: 'srv', to: 'lap', d: 'M735 420 C 760 480, 740 520, 712 545', color: C.green, speed: 1.8, label: 'HTTPS' },
];

/** Decorative orbits: [cx, cy, rx, ry, rotation°, period s, phase at start]. Travel left → bottom → right → top. */
const ORBITS: [number, number, number, number, number, number, number][] = [
  [455, 300, 380, 190, 0, 70, 18 / 70],
  [455, 330, 300, 250, -14, 95, 60 / 95],
];

function linksOf(id: string): [string, string][] {
  return LINKS.filter((l) => l.from === id || l.to === id).map((l) => {
    const other = NODE_BY_ID[l.from === id ? l.to : l.from];
    return [`${l.from === id ? '→' : '←'} ${other.label}`, l.label ?? 'Telemetry'];
  });
}

/** Points along a link's single cubic Bézier ("M x y C x1 y1, x2 y2, x y"). */
function sampleLink(d: string, n = 24): [number, number][] {
  const [x0, y0, x1, y1, x2, y2, x3, y3] = (d.match(/-?\d+(\.\d+)?/g) ?? []).map(Number);
  return Array.from({ length: n + 1 }, (_, i) => {
    const t = i / n;
    const u = 1 - t;
    return [u * u * u * x0 + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x3, u * u * u * y0 + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y3];
  });
}

function sampleOrbit([cx, cy, rx, ry, rot]: (typeof ORBITS)[number], n = 72): [number, number][] {
  const a = (rot * Math.PI) / 180;
  return Array.from({ length: n + 1 }, (_, i) => {
    const th = Math.PI - (2 * Math.PI * i) / n;
    const x = rx * Math.cos(th);
    const y = ry * Math.sin(th);
    return [cx + x * Math.cos(a) - y * Math.sin(a), cy + x * Math.sin(a) + y * Math.cos(a)];
  });
}

/* ------------------------------------------------------------------ */
/*  Node artwork                                                       */
/* ------------------------------------------------------------------ */

function Satellite({ scale = 1 }: { scale?: number }) {
  const panel = (x: number) => (
    <G transform={`translate(${x},-14)`}>
      <Rect width={74} height={28} rx={2} fill="url(#g-panel)" stroke="#93c5fd" strokeOpacity={0.45} strokeWidth={0.8} />
      {[1, 2, 3, 4, 5].map((i) => <Line key={i} x1={i * 12.3} y1={0} x2={i * 12.3} y2={28} stroke="#172554" strokeWidth={0.8} />)}
      <Line x1={0} y1={14} x2={74} y2={14} stroke="#172554" strokeWidth={0.8} />
    </G>
  );
  return (
    <G transform={`scale(${scale})`}>
      <Line x1={-32} y1={0} x2={-20} y2={0} stroke="#94a3b8" strokeWidth={2} />
      <Line x1={20} y1={0} x2={32} y2={0} stroke="#94a3b8" strokeWidth={2} />
      {panel(-106)}
      {panel(32)}
      <Rect x={-20} y={-24} width={40} height={48} rx={5} fill="url(#g-gold)" stroke="#fcd34d" strokeOpacity={0.4} />
      <Rect x={-14} y={-17} width={28} height={6} rx={1.5} fill="#78350f" opacity={0.45} />
      <Rect x={-14} y={-6} width={28} height={6} rx={1.5} fill="#78350f" opacity={0.35} />
      <Path d="M-14 24 Q 0 46 14 24 Z" fill="#cbd5e1" stroke="#64748b" />
      <Line x1={0} y1={30} x2={0} y2={42} stroke="#e2e8f0" strokeWidth={1.5} />
      <Circle cx={0} cy={43} r={2.2} fill="#f8fafc" />
      <Line x1={10} y1={-24} x2={16} y2={-38} stroke="#cbd5e1" strokeWidth={1.2} />
      <Circle cx={16} cy={-39} r={2.4} fill="#f43f5e" />
    </G>
  );
}

function GroundStation() {
  return (
    <G>
      <Circle cx={0} cy={-30} r={22} fill="none" stroke={C.gold} strokeOpacity={0.35} />
      <Path d="M-14 48 L0 10 L14 48 Z" fill="#1e293b" stroke="#475569" />
      <Line x1={-9} y1={34} x2={9} y2={34} stroke="#475569" />
      <Line x1={-5} y1={22} x2={5} y2={22} stroke="#475569" />
      <Rect x={-24} y={46} width={48} height={8} rx={2} fill="#334155" />
      <G transform="rotate(-28 0 -6)">
        <Path d="M-30 -14 Q 0 22 30 -14 Z" fill="url(#g-dish)" stroke="#cbd5e1" strokeOpacity={0.7} />
        <Line x1={0} y1={2} x2={0} y2={-26} stroke="#e2e8f0" strokeWidth={1.5} />
        <Circle cx={0} cy={-28} r={3} fill={C.gold} />
      </G>
      <Circle cx={0} cy={6} r={4} fill="#475569" />
      <Circle cx={18} cy={40} r={2} fill="#34d399" />
    </G>
  );
}

function ServerRack() {
  return (
    <G>
      <Rect x={-48} y={-72} width={96} height={150} rx={8} fill="url(#g-rack)" stroke="#334155" />
      <Rect x={-48} y={-72} width={96} height={14} rx={8} fill="#1e293b" />
      <SvgText x={0} y={-62} textAnchor="middle" fontSize={7} fill={C.tealSoft} fontFamily={MONO} letterSpacing={1}>CLUSTER-01</SvgText>
      {[0, 1, 2, 3, 4, 5].map((i) => (
        <G key={i} transform={`translate(-40, ${-52 + i * 21})`}>
          <Rect width={80} height={16} rx={2.5} fill="#0b1324" stroke="#1e293b" />
          {[0, 1, 2, 3, 4, 5, 6].map((k) => <Rect key={k} x={6 + k * 5} y={5} width={2.5} height={6} rx={1} fill="#134e4a" />)}
          <Circle cx={58} cy={8} r={2} fill="#34d399" />
          <Circle cx={66} cy={8} r={2} fill={C.teal} />
          <Circle cx={74} cy={8} r={2} fill={i === 3 ? '#fbbf24' : '#334155'} />
        </G>
      ))}
      <Ellipse cx={0} cy={84} rx={58} ry={6} fill={C.teal} opacity={0.12} />
    </G>
  );
}

function Laptop() {
  return (
    <G>
      <Rect x={-70} y={-58} width={140} height={88} rx={6} fill="#0f172a" stroke="#475569" />
      <Rect x={-63} y={-51} width={126} height={74} rx={2} fill="#020617" />
      <Rect x={-63} y={-51} width={20} height={74} fill="#0b1324" />
      {[0, 1, 2, 3].map((i) => <Rect key={i} x={-59} y={-45 + i * 9} width={12} height={3} rx={1} fill={i === 0 ? C.teal : '#1e293b'} />)}
      {[0, 1, 2].map((i) => (
        <G key={i} transform={`translate(${-38 + i * 33}, -45)`}>
          <Rect width={29} height={14} rx={2} fill="#0f1b30" />
          <Rect x={3} y={3} width={12} height={2} rx={1} fill="#475569" />
          <Rect x={3} y={8} width={8 + i * 5} height={3} rx={1} fill={[C.teal, C.gold, C.green][i]} />
        </G>
      ))}
      <Rect x={-38} y={-27} width={95} height={44} rx={2} fill="#0f1b30" />
      <Polyline points="-34,8 -24,2 -14,6 -4,-6 6,-2 16,-14 26,-8 36,-18 46,-10 53,-16" fill="none" stroke={C.teal} strokeWidth={1.6} />
      <Polyline points="-34,12 -20,10 -6,4 8,8 22,0 36,4 53,-2" fill="none" stroke={C.gold} strokeWidth={1.2} opacity={0.7} />
      <Path d="M-84 30 L84 30 L76 42 L-76 42 Z" fill="#334155" stroke="#475569" />
      <Rect x={-14} y={31} width={28} height={3} rx={1.5} fill="#1e293b" />
    </G>
  );
}

function SensorGlyph({ kind }: { kind: SensorKind }) {
  switch (kind) {
    case 'temp':
      return <Path d="M-1.5 -6 v7.5 a3.5 3.5 0 1 0 3 0 v-7.5 a1.5 1.5 0 0 0 -3 0z" fill="none" stroke="#fb923c" strokeWidth={1.4} />;
    case 'humidity':
      return <Path d="M0 -7 C 4 -2, 5 1, 5 3 a5 5 0 0 1 -10 0 c0 -2 1 -5 5 -10z" fill="none" stroke="#60a5fa" strokeWidth={1.4} />;
    case 'air':
      return <Path d="M-6 -3 h8 a2.5 2.5 0 1 0 -2.5 -2.5 M-6 1 h11 a2.5 2.5 0 1 1 -2.5 2.5 M-6 5 h6" fill="none" stroke="#34d399" strokeWidth={1.4} strokeLinecap="round" />;
    case 'power':
      return <Path d="M1 -7 L-4 1 H0 L-1 7 L4 -1 H0 Z" fill="#fbbf24" />;
  }
}

function Esp32({ sensor }: { sensor: SensorKind }) {
  return (
    <G>
      <Circle r={26} fill="none" stroke={C.teal} strokeOpacity={0.3} />
      {Array.from({ length: 8 }).map((_, i) => (
        <G key={i}>
          <Rect x={-26 + i * 7} y={-20} width={2.5} height={4} fill="#cbd5e1" opacity={0.6} />
          <Rect x={-26 + i * 7} y={16} width={2.5} height={4} fill="#cbd5e1" opacity={0.6} />
        </G>
      ))}
      <Rect x={-32} y={-17} width={64} height={34} rx={4} fill="url(#g-pcb)" stroke="#155e75" />
      <Rect x={-24} y={-11} width={28} height={22} rx={2} fill="url(#g-shield)" stroke="#94a3b8" strokeOpacity={0.6} />
      <SvgText x={-10} y={2.5} textAnchor="middle" fontSize={5.5} fill="#334155" fontFamily={MONO} fontWeight="700">ESP32</SvgText>
      <Path d="M8 -12 h16 v4 h-12 v4 h12 v4 h-12 v4 h12" fill="none" stroke="#fbbf24" strokeOpacity={0.8} strokeWidth={1.2} />
      <Circle cx={26} cy={11} r={1.8} fill="#34d399" />
      <G transform="translate(0,-36)">
        <Circle r={11} fill="#0b1324" stroke="#334155" />
        <SensorGlyph kind={sensor} />
      </G>
    </G>
  );
}

/* ------------------------------------------------------------------ */
/*  Motion overlays (native driver)                                     */
/* ------------------------------------------------------------------ */

/** A value looping 0 → 1 every `period` ms, starting at `phase`. */
function useLoop(period: number, phase: number, enabled: boolean) {
  const [v] = useState(() => new Animated.Value(0));
  useEffect(() => {
    if (!enabled) return;
    v.setValue(0);
    const loop = Animated.loop(Animated.timing(v, { toValue: 1, duration: period, easing: Easing.linear, useNativeDriver: true }));
    loop.start();
    return () => loop.stop();
  }, [v, period, enabled]);
  // shift by the start phase, wrapping at 1
  return useMemo(() => (phase ? (Animated.modulo(Animated.add(v, phase), 1) as unknown as Animated.Value) : v), [v, phase]);
}

function along(t: Animated.Value, pts: [number, number][], k: number, half: number) {
  const input = pts.map((_, i) => i / (pts.length - 1));
  return [
    { translateX: t.interpolate({ inputRange: input, outputRange: pts.map((p) => p[0] * k - half) }) },
    { translateY: t.interpolate({ inputRange: input, outputRange: pts.map((p) => p[1] * k - half) }) },
  ];
}

function Packets({ link, k, hi, dim, enabled }: { link: SceneLink; k: number; hi: boolean; dim: boolean; enabled: boolean }) {
  const pts = useMemo(() => sampleLink(link.d), [link.d]);
  const t = useLoop(link.speed * 1000, 0, enabled);
  const shifted = useMemo(() => [0, 1 / 3, 2 / 3].map((o) => (o ? (Animated.modulo(Animated.add(t, o), 1) as unknown as Animated.Value) : t)), [t]);
  const size = Math.max(4, (hi ? 8 : 6) * k);
  return (
    <>
      {shifted.map((s, i) => (
        <Animated.View
          key={i}
          style={{
            position: 'absolute', left: 0, top: 0, width: size, height: size, borderRadius: size / 2, backgroundColor: link.color, opacity: dim ? 0.12 : 1,
            shadowColor: link.color, shadowOpacity: 0.9, shadowRadius: 4, shadowOffset: { width: 0, height: 0 },
            transform: along(s, pts, k, size / 2),
          }}
        />
      ))}
    </>
  );
}

function Orbiter({ orbit, k, enabled }: { orbit: (typeof ORBITS)[number]; k: number; enabled: boolean }) {
  const pts = useMemo(() => sampleOrbit(orbit), [orbit]);
  const t = useLoop(orbit[5] * 1000, orbit[6], enabled);
  const box = 70 * k; // satellite at scale 0.3 is ~64 units wide
  return (
    <Animated.View pointerEvents="none" style={{ position: 'absolute', left: 0, top: 0, width: box, height: box, opacity: 0.75, transform: along(t, pts, k, box / 2) }}>
      <Svg width={box} height={box} viewBox="-35 -35 70 70">
        <Satellite scale={0.3} />
      </Svg>
    </Animated.View>
  );
}

function Pulse({ x, y, enabled }: { x: number; y: number; enabled: boolean }) {
  const t = useLoop(2400, 0, enabled);
  return (
    <Animated.View
      pointerEvents="none"
      style={{
        position: 'absolute', left: x - 16, top: y - 16, width: 32, height: 32, borderRadius: 16, borderWidth: 1.5, borderColor: '#fda4af',
        opacity: t.interpolate({ inputRange: [0, 1], outputRange: [0.9, 0] }),
        transform: [{ scale: t.interpolate({ inputRange: [0, 1], outputRange: [0.25, 1] }) }],
      }}
    />
  );
}

/* ------------------------------------------------------------------ */
/*  Scene                                                              */
/* ------------------------------------------------------------------ */

export default function NetworkScene({ width: maxWidth }: { width?: number }) {
  const { width: screenW } = useWindowDimensions();
  const width = Math.min(maxWidth ?? screenW - 40, 900);
  const k = width / W;
  const height = H * k;
  // React Native draws the scene at phone size, so labels are enlarged to stay readable
  const ts = Math.min(2, Math.max(1, 0.7 / k));
  const [pinned, setPinned] = useState<string | null>(null);
  const [sat, setSat] = useState<SatPick | null>(null);
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    AccessibilityInfo.isReduceMotionEnabled().then(setReduced).catch(() => {});
    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduced);
    return () => sub.remove();
  }, []);
  const motion = !reduced;

  const connected = useMemo(() => {
    if (!pinned) return null;
    const ids = new Set<string>([pinned]);
    const links = new Set<string>();
    for (const l of LINKS) {
      if (l.from === pinned || l.to === pinned) {
        links.add(l.id);
        ids.add(l.from);
        ids.add(l.to);
      }
    }
    return { ids, links };
  }, [pinned]);
  const activeNode = pinned ? NODE_BY_ID[pinned] : null;

  return (
    <View style={{ alignSelf: 'center' }}>
      <View
        style={{ width, height }}
        accessible={false}
        accessibilityLabel="Animated diagram of ESP32 sensors sending data via an edge gateway and satellite to the cloud and an operator laptop"
      >
        <Svg width={width} height={height} viewBox={`0 0 ${W} ${H}`}>
          <Defs>
            <LinearGradient id="g-panel" x1="0" y1="0" x2="1" y2="1">
              <Stop offset="0" stopColor="#1e3a8a" />
              <Stop offset="1" stopColor="#2563eb" />
            </LinearGradient>
            <LinearGradient id="g-gold" x1="0" y1="0" x2="1" y2="1">
              <Stop offset="0" stopColor="#fde68a" />
              <Stop offset="0.5" stopColor="#d97706" />
              <Stop offset="1" stopColor="#92400e" />
            </LinearGradient>
            <LinearGradient id="g-dish" x1="0" y1="0" x2="0" y2="1">
              <Stop offset="0" stopColor="#f1f5f9" />
              <Stop offset="1" stopColor="#64748b" />
            </LinearGradient>
            <LinearGradient id="g-rack" x1="0" y1="0" x2="0" y2="1">
              <Stop offset="0" stopColor="#111c31" />
              <Stop offset="1" stopColor="#0a1120" />
            </LinearGradient>
            <LinearGradient id="g-pcb" x1="0" y1="0" x2="1" y2="1">
              <Stop offset="0" stopColor="#0f3a4a" />
              <Stop offset="1" stopColor="#082f3a" />
            </LinearGradient>
            <LinearGradient id="g-shield" x1="0" y1="0" x2="1" y2="1">
              <Stop offset="0" stopColor="#e2e8f0" />
              <Stop offset="1" stopColor="#94a3b8" />
            </LinearGradient>
          </Defs>

          {/* tap on empty space releases a pinned node */}
          <Rect width={W} height={H} fill="#000" fillOpacity={0.001} onPress={() => setPinned(null)} />

          {/* Layer 1: globe + orbits */}
          <Globe cx={GLOBE.cx} cy={GLOBE.cy} r={GLOBE.r} textScale={ts} onPickSatellite={setSat} />
          <Path d="M75 300 a380 190 0 1 0 760 0 a380 190 0 1 0 -760 0" fill="none" stroke={C.gold} strokeOpacity={0.16} strokeDasharray="3 7" />
          <Path d="M155 330 a300 250 0 1 0 600 0 a300 250 0 1 0 -600 0" fill="none" stroke={C.teal} strokeOpacity={0.1} strokeDasharray="2 9" transform="rotate(-14 455 330)" />

          {/* Layer 2: links + nodes */}
          {LINKS.map((l) => {
            const dim = !!connected && !connected.links.has(l.id);
            const hi = !!connected?.links.has(l.id);
            return (
              <G key={l.id} opacity={dim ? 0.12 : 1}>
                <Path d={l.d} fill="none" stroke={l.color} strokeOpacity={hi ? 0.35 : 0.14} strokeWidth={hi ? 7 : 5} strokeLinecap="round" />
                <Path d={l.d} fill="none" stroke={l.color} strokeOpacity={hi ? 0.95 : 0.55} strokeWidth={1.4} strokeDasharray={l.dashed ? '4 6' : '10 10'} />
              </G>
            );
          })}

          {NODES.map((n) => {
            const dim = !!connected && !connected.ids.has(n.id);
            const isActive = pinned === n.id;
            const labelY = n.kind === 'esp32' ? 34 + 8 * (ts - 1) : n.kind === 'server' ? 100 : n.kind === 'laptop' ? 60 + 8 * (ts - 1) : n.kind === 'station' ? 72 : -56 * (n.scale ?? 1) + (n.scale ? -4 : 0);
            return (
              <G key={n.id} transform={`translate(${n.x} ${n.y})`} opacity={dim ? 0.3 : 1} onPress={() => setPinned((p) => (p === n.id ? null : n.id))}>
                {/* generous tap target */}
                <Circle r={n.kind === 'esp32' ? 44 : 70 * (n.scale ?? 1)} fill="#000" fillOpacity={0.001} />
                <G scale={isActive ? 1.08 : 1}>
                  {n.kind === 'satellite' && <Satellite scale={n.scale} />}
                  {n.kind === 'station' && <GroundStation />}
                  {n.kind === 'server' && <ServerRack />}
                  {n.kind === 'laptop' && <Laptop />}
                  {n.kind === 'esp32' && <Esp32 sensor={n.sensor!} />}
                </G>
                {isActive && <Circle r={n.kind === 'esp32' ? 44 : 92 * (n.scale ?? 1)} fill="none" stroke={C.teal} strokeOpacity={0.35} strokeDasharray="3 5" />}
                <SvgText
                  y={labelY}
                  textAnchor="middle"
                  fontSize={(n.kind === 'esp32' ? 9.5 : 11) * ts}
                  fill={isActive ? '#ccfbf1' : '#94a3b8'}
                  fontFamily={n.kind === 'esp32' ? MONO : undefined}
                  fontWeight="600"
                >
                  {n.kind === 'esp32' ? n.label.replace('ESP32-', '') : n.label}
                </SvgText>
              </G>
            );
          })}
        </Svg>

        {/* motion */}
        <View pointerEvents="none" style={{ position: 'absolute', left: 0, top: 0, width, height }}>
          {ORBITS.map((o, i) => <Orbiter key={i} orbit={o} k={k} enabled={motion} />)}
          {LINKS.map((l) => (
            <Packets key={l.id} link={l} k={k} hi={!!connected?.links.has(l.id)} dim={!!connected && !connected.links.has(l.id)} enabled={motion} />
          ))}
          {motion && <Pulse x={GLOBE.cx * k} y={GLOBE.cy * k} enabled={motion} />}
        </View>

        {/* inspector card */}
        {activeNode && (
          <View
            pointerEvents="none"
            style={{
              position: 'absolute',
              width: 224,
              left: Math.min(Math.max(activeNode.x * k - 112, 0), width - 224),
              ...(activeNode.y > H * 0.55 ? { bottom: height - (activeNode.y * k - 64 * k) + 6 } : { top: activeNode.y * k + 56 * k }),
              borderRadius: 12, borderWidth: 1, borderColor: 'rgba(255,255,255,0.1)', backgroundColor: 'rgba(10,17,32,0.96)', padding: 12,
              shadowColor: '#000', shadowOpacity: 0.5, shadowRadius: 16, shadowOffset: { width: 0, height: 8 }, elevation: 8,
            }}
          >
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: T.good }} />
              <Text style={{ fontFamily: MONO, fontSize: 12, fontWeight: '600', color: T.text }}>{activeNode.label}</Text>
            </View>
            <Text style={{ marginTop: 2, fontSize: 11, color: T.muted }}>{activeNode.role}</Text>
            <View style={{ marginTop: 8, paddingTop: 8, borderTopWidth: 1, borderTopColor: 'rgba(255,255,255,0.05)', gap: 5 }}>
              {linksOf(activeNode.id).map(([kk, v]) => (
                <View key={kk} style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 8 }}>
                  <Text style={{ flexShrink: 1, fontSize: 11, color: T.muted }}>{kk}</Text>
                  <Text style={{ fontFamily: MONO, fontSize: 11, color: T.text }}>{v}</Text>
                </View>
              ))}
            </View>
            <Text style={{ marginTop: 8, fontSize: 10, color: T.brandSoft }}>Pinned · tap anywhere to release</Text>
          </View>
        )}
      </View>

      {/* tapped satellite: live details (shown as a tooltip on the web) */}
      {sat && (
        <Text style={{ marginTop: 6, textAlign: 'center', fontSize: 11, lineHeight: 15, color: '#a5f3fc' }} accessibilityLiveRegion="polite">
          {sat.text}
        </Text>
      )}
    </View>
  );
}
