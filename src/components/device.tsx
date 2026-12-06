/**
 * Live-device illustrations carried over from the web console: the ESP32 DevKit board, the rotating
 * country locator globe with its laser scanner, and the "<NAME> FOUND" scanner read-out.
 */
import { geoCentroid, geoDistance, geoGraticule10, geoOrthographic, geoPath } from 'd3-geo';
import type { Feature, Geometry } from 'geojson';
import { useIsFocused } from 'expo-router';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, Animated, AppState, Easing, Text, View } from 'react-native';
import Svg, { Circle, Defs, G, Line, LinearGradient, Path, RadialGradient, Rect, Stop, Text as SvgText } from 'react-native-svg';
import { feature } from 'topojson-client';
import type { GeometryCollection, Topology } from 'topojson-specification';
import countriesTopo from 'world-atlas/countries-110m.json';
import { MONO } from '@/lib/theme';

function useReducedMotion() {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    AccessibilityInfo.isReduceMotionEnabled().then(setReduced).catch(() => {});
    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduced);
    return () => sub.remove();
  }, []);
  return reduced;
}

/** True while this screen is focused and the app is in the foreground — animations pause otherwise. */
function useActive() {
  const focused = useIsFocused();
  const [fg, setFg] = useState(AppState.currentState === 'active');
  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => setFg(s === 'active'));
    return () => sub.remove();
  }, []);
  return focused && fg;
}

/* ------------------------------------------------------------------ */
/*  ESP32 DevKit illustration                                          */
/* ------------------------------------------------------------------ */

export function Esp32Board({ live, width = 84 }: { live: boolean; width?: number }) {
  const k = width / 120;
  const height = 160 * k;
  const [blink] = useState(() => new Animated.Value(1));
  const active = useActive();
  useEffect(() => {
    if (!live || !active) {
      blink.setValue(1);
      return;
    }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(blink, { toValue: 0.15, duration: 500, useNativeDriver: true }),
        Animated.timing(blink, { toValue: 1, duration: 500, useNativeDriver: true }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [live, active, blink]);
  return (
    <View style={{ width, height }} accessible={false}>
      <Svg width={width} height={height} viewBox="0 0 120 160">
        <Defs>
          <LinearGradient id="pcb" x1="0" y1="0" x2="1" y2="1">
            <Stop offset="0" stopColor="#1f2937" />
            <Stop offset="1" stopColor="#0b1220" />
          </LinearGradient>
          <LinearGradient id="can" x1="0" y1="0" x2="1" y2="1">
            <Stop offset="0" stopColor="#e5e7eb" />
            <Stop offset="1" stopColor="#9ca3af" />
          </LinearGradient>
        </Defs>
        {Array.from({ length: 15 }).map((_, i) => (
          <G key={i}>
            <Rect x={14} y={22 + i * 8.4} width={6} height={5} rx={1} fill="#d4a72c" opacity={0.85} />
            <Rect x={100} y={22 + i * 8.4} width={6} height={5} rx={1} fill="#d4a72c" opacity={0.85} />
          </G>
        ))}
        <Rect x={20} y={8} width={80} height={146} rx={6} fill="url(#pcb)" stroke="#334155" />
        <Path d="M32 14 h56 v6 h-50 v5 h50 v5 h-56" fill="none" stroke="#d4a72c" strokeWidth={1.6} opacity={0.9} />
        <Rect x={30} y={34} width={60} height={50} rx={3} fill="url(#can)" stroke="#6b7280" />
        <SvgText x={60} y={56} textAnchor="middle" fontSize={8} fontWeight="700" fill="#374151" fontFamily={MONO}>ESP32</SvgText>
        <SvgText x={60} y={67} textAnchor="middle" fontSize={5} fill="#4b5563" fontFamily={MONO}>WROOM-32</SvgText>
        <Rect x={44} y={96} width={32} height={18} rx={2} fill="#111827" stroke="#374151" />
        <Rect x={30} y={120} width={10} height={6} rx={1} fill="#111827" />
        <Rect x={80} y={120} width={10} height={6} rx={1} fill="#111827" />
        <Circle cx={35} cy={140} r={4} fill="#1f2937" stroke="#4b5563" />
        <Circle cx={85} cy={140} r={4} fill="#1f2937" stroke="#4b5563" />
        <Rect x={50} y={144} width={20} height={12} rx={2} fill="#9ca3af" stroke="#6b7280" />
        <Circle cx={68} cy={128} r={2.4} fill={live ? '#f43f5e' : '#4b5563'} />
        {!live && <Circle cx={52} cy={128} r={2.4} fill="#4b5563" />}
      </Svg>
      {/* activity LED blinks while data is flowing */}
      {live && (
        <Animated.View
          style={{ position: 'absolute', left: (52 - 2.4) * k, top: (128 - 2.4) * k, width: 4.8 * k, height: 4.8 * k, borderRadius: 2.4 * k, backgroundColor: '#2dd4bf', opacity: blink }}
        />
      )}
    </View>
  );
}

/* ------------------------------------------------------------------ */
/*  Country locator globe (Natural Earth 110m)                          */
/* ------------------------------------------------------------------ */

type CountryFeature = Feature<Geometry, { name: string }>;
let countriesCache: CountryFeature[] | null = null;
function countries() {
  if (!countriesCache) {
    const topo = countriesTopo as unknown as Topology<{ countries: GeometryCollection<{ name: string }> }>;
    countriesCache = (feature(topo, topo.objects.countries) as unknown as { features: CountryFeature[] }).features;
  }
  return countriesCache;
}
const graticule = geoGraticule10();

/** Centroid [lon, lat] of a country by name, e.g. to place a device when no coordinates are known. */
export function countryCentroid(name?: string): { lat: number; lon: number } | undefined {
  if (!name) return undefined;
  const f = countries().find((c) => c.properties.name.toLowerCase() === name.trim().toLowerCase());
  if (!f) return undefined;
  const [lon, lat] = geoCentroid(f);
  return { lat, lon };
}

/** One full turn every 90 s. */
const SPIN_DEG_PER_SEC = 4;
/** One top → bottom laser pass; it then returns bottom → top. */
const SCAN_MS = 3000;
const BEAM_OVERHANG = 12;
/** Room around the globe box for the beam's emitters. */
const BEAM_PAD = BEAM_OVERHANG + 6;
/** How long "<name> FOUND" stays after the beam crosses the device. */
const FOUND_HOLD_MS = 2200;
/** Globe re-projection rate. The spin is slow (0.4° per frame at 10 fps), so this looks smooth. */
const GLOBE_FRAME_MS = 100;

export function CountryGlobe({
  country, size = 140, marker, onLockChange,
}: {
  country?: string;
  size?: number;
  marker?: { lat: number; lon: number };
  /** Called when the beam locks onto / releases the device marker. */
  onLockChange?: (locked: boolean) => void;
}) {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, '');
  const reduced = useReducedMotion();
  const active = useActive();
  const match = useMemo(
    () => (country ? countries().find((c) => c.properties.name.toLowerCase() === country.trim().toLowerCase()) : undefined),
    [country],
  );
  const r = size / 2 - 4;
  const c = size / 2;
  const TRAIL = r * 0.9;
  // globe clock: spin time (s) and scanner phase (0..2, down then up), advanced by the frame timer
  const [frame, setFrame] = useState({ elapsed: 0, scanPhase: 0 });
  const [locked, setLocked] = useState(false);
  const lockedRef = useRef(false);
  const onLock = useRef(onLockChange);
  useEffect(() => {
    onLock.current = onLockChange;
  });

  // Start with the device (or reported country, or Africa/Europe) facing the viewer, then spin eastward.
  const [lon0, lat0] = marker ? [marker.lon, marker.lat] : match ? geoCentroid(match) : [20, 15];
  const tilt = -Math.max(-30, Math.min(30, lat0 * 0.6));

  // Shared clock for the scanner: the native beam animation and the JS lock detection both start here.
  const [scan] = useState(() => new Animated.Value(0));
  const spinStart = useRef(0);
  const foundAt = useRef(-Infinity);

  useEffect(() => {
    if (reduced || !active) return;
    scan.setValue(0);
    const scanStart = Date.now();
    if (!spinStart.current) spinStart.current = scanStart;
    const base = spinStart.current;
    const loop = Animated.loop(Animated.timing(scan, { toValue: 2, duration: SCAN_MS * 2, easing: Easing.linear, useNativeDriver: true }));
    loop.start();
    const id = setInterval(() => {
      const t = Date.now();
      setFrame({ elapsed: (t - base) / 1000, scanPhase: ((t - scanStart) % (SCAN_MS * 2)) / SCAN_MS });
    }, GLOBE_FRAME_MS);
    return () => {
      loop.stop();
      clearInterval(id);
    };
  }, [reduced, active, scan]);

  const projection = useMemo(
    () => geoOrthographic().scale(r).translate([c, c]).clipAngle(90).rotate([-lon0 + (reduced ? 0 : frame.elapsed * SPIN_DEG_PER_SEC), tilt]),
    [r, c, lon0, tilt, frame.elapsed, reduced],
  );
  const paths = useMemo(() => {
    const path = geoPath(projection).digits(1);
    return {
      grid: path(graticule) ?? '',
      land: countries().map((f) => path(f) ?? '').join(''),
      hi: match ? path(match) ?? '' : '',
    };
  }, [projection, match]);

  // live device dot — only on the visible hemisphere
  const dot = useMemo(() => {
    if (!marker) return null;
    const rot = projection.rotate();
    const visible = geoDistance([marker.lon, marker.lat], [-rot[0], -rot[1]]) < Math.PI / 2 - 0.05;
    const pt = projection([marker.lon, marker.lat]);
    return pt && visible ? { x: pt[0], y: pt[1] } : null;
  }, [projection, marker]);

  // scanner position as computed on the JS side (matches the native beam to within a frame)
  const scanPhase = reduced || !active ? 0 : frame.scanPhase;
  const beamY = c - r + (scanPhase < 1 ? scanPhase : 2 - scanPhase) * 2 * r;
  const latLabel = (() => {
    if (Math.abs(beamY - c) > r * 0.8) return '';
    const inv = projection.invert?.([c, beamY]);
    return inv && Number.isFinite(inv[1]) ? `${Math.abs(inv[1]).toFixed(1)}°${inv[1] >= 0 ? 'N' : 'S'}` : '';
  })();

  // lock-on: the beam crosses the visible device dot
  useEffect(() => {
    const now = Date.now();
    if (dot && !reduced && Math.abs(beamY - dot.y) < 6 && now - foundAt.current > FOUND_HOLD_MS) foundAt.current = now;
    const showing = now - foundAt.current < FOUND_HOLD_MS;
    if (showing !== lockedRef.current) {
      lockedRef.current = showing;
      setLocked(showing);
      onLock.current?.(showing);
    }
  }, [frame, dot, beamY, reduced]);
  useEffect(() => () => {
    if (lockedRef.current) onLock.current?.(false);
  }, []);

  const [lockAnim] = useState(() => new Animated.Value(1));
  useEffect(() => {
    if (!locked) return;
    lockAnim.setValue(0);
    Animated.timing(lockAnim, { toValue: 1, duration: 500, useNativeDriver: true }).start();
  }, [locked, lockAnim]);

  const [pulse] = useState(() => new Animated.Value(0));
  useEffect(() => {
    if (!marker || reduced || !active) return;
    const loop = Animated.loop(Animated.timing(pulse, { toValue: 1, duration: 1800, easing: Easing.out(Easing.quad), useNativeDriver: true }));
    loop.start();
    return () => loop.stop();
  }, [marker, reduced, active, pulse]);

  const x0 = c - r - BEAM_OVERHANG;
  const x1 = c + r + BEAM_OVERHANG;
  const br = r + 9;
  const bl = 10;
  const beamTranslate = scan.interpolate({ inputRange: [0, 1, 2], outputRange: [c - r, c + r, c - r] });
  const trailTranslate = scan.interpolate({ inputRange: [0, 1, 2], outputRange: [0, 2 * r, 0] });
  const downOpacity = scan.interpolate({ inputRange: [0, 0.999, 1, 2], outputRange: [1, 1, 0, 0] });
  const upOpacity = scan.interpolate({ inputRange: [0, 0.999, 1, 2], outputRange: [0, 0, 1, 1] });

  return (
    <View style={{ width: size, height: size }} accessible accessibilityRole="image" accessibilityLabel={match ? `Rotating globe highlighting ${match.properties.name}` : 'Rotating globe'}>
      <Svg width={size} height={size}>
        <Defs>
          <RadialGradient id={`${uid}o`} cx="38%" cy="32%" r="75%">
            <Stop offset="0" stopColor="#12456b" />
            <Stop offset="1" stopColor="#061a2e" />
          </RadialGradient>
          <RadialGradient id={`${uid}a`} cx="50%" cy="50%" r="50%">
            <Stop offset="0.86" stopColor="#5eead4" stopOpacity={0} />
            <Stop offset="0.95" stopColor="#5eead4" stopOpacity={0.25} />
            <Stop offset="1" stopColor="#5eead4" stopOpacity={0} />
          </RadialGradient>
          <RadialGradient id={`${uid}s`} cx="35%" cy="30%" r="80%">
            <Stop offset="0.55" stopColor="#020617" stopOpacity={0} />
            <Stop offset="1" stopColor="#020617" stopOpacity={0.55} />
          </RadialGradient>
        </Defs>
        <Circle cx={c} cy={c} r={size / 2} fill={`url(#${uid}a)`} />
        <Circle cx={c} cy={c} r={r} fill={`url(#${uid}o)`} />
        <Path d={paths.grid} fill="none" stroke="#5eead4" strokeOpacity={0.1} strokeWidth={0.5} />
        <Path d={paths.land} fill="#1f5f52" stroke="#0b2a3f" strokeWidth={0.4} />
        {paths.hi ? (
          <>
            <Path d={paths.hi} fill="none" stroke="#2dd4bf" strokeWidth={4} strokeOpacity={0.25} />
            <Path d={paths.hi} fill="#2dd4bf" stroke="#ccfbf1" strokeWidth={0.8} />
          </>
        ) : null}
        <Circle cx={c} cy={c} r={r} fill={`url(#${uid}s)`} />
        <Circle cx={c} cy={c} r={r} fill="none" stroke="#5eead4" strokeOpacity={0.35} />
        <G stroke="#5eead4" strokeOpacity={0.45} strokeWidth={1.2} fill="none" strokeLinecap="round">
          <Path d={`M${c - br} ${c - br + bl} V${c - br} H${c - br + bl}`} />
          <Path d={`M${c + br - bl} ${c - br} H${c + br} V${c - br + bl}`} />
          <Path d={`M${c - br} ${c + br - bl} V${c + br} H${c - br + bl}`} />
          <Path d={`M${c + br - bl} ${c + br} H${c + br} V${c + br - bl}`} />
        </G>
      </Svg>

      {/* translucent scan layer trailing the beam, clipped to the planet */}
      {!reduced && (
        <View pointerEvents="none" style={{ position: 'absolute', left: c - r, top: c - r, width: 2 * r, height: 2 * r, borderRadius: r, overflow: 'hidden' }}>
          <Animated.View style={{ position: 'absolute', left: 0, top: -TRAIL, opacity: downOpacity, transform: [{ translateY: trailTranslate }] }}>
            <Trail w={2 * r} h={TRAIL} dir="down" id={`${uid}td`} />
          </Animated.View>
          <Animated.View style={{ position: 'absolute', left: 0, top: 0, opacity: upOpacity, transform: [{ translateY: trailTranslate }] }}>
            <Trail w={2 * r} h={TRAIL} dir="up" id={`${uid}tu`} />
          </Animated.View>
        </View>
      )}

      {/* live device location */}
      {dot && (
        <View pointerEvents="none" style={{ position: 'absolute', left: dot.x - 14, top: dot.y - 14, width: 28, height: 28, alignItems: 'center', justifyContent: 'center' }}>
          <Animated.View
            style={{
              position: 'absolute', width: 18, height: 18, borderRadius: 9, backgroundColor: '#ef4444',
              opacity: pulse.interpolate({ inputRange: [0, 1], outputRange: [0.55, 0] }),
              transform: [{ scale: pulse.interpolate({ inputRange: [0, 1], outputRange: [0.33, 1] }) }],
            }}
          />
          {locked && (
            <Animated.View
              style={{
                position: 'absolute', width: 26, height: 26, borderRadius: 13, borderWidth: 1.2, borderColor: '#4ade80',
                opacity: lockAnim.interpolate({ inputRange: [0, 1], outputRange: [1, 0] }),
                transform: [{ scale: lockAnim.interpolate({ inputRange: [0, 1], outputRange: [0.3, 1] }) }],
              }}
            />
          )}
          <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: '#ef4444', borderWidth: 0.8, borderColor: '#fee2e2' }} />
        </View>
      )}

      {/* fixed-length laser beam */}
      {!reduced && (
        <Animated.View pointerEvents="none" style={{ position: 'absolute', left: -BEAM_PAD, top: -14, width: size + 2 * BEAM_PAD, height: 28, transform: [{ translateY: beamTranslate }] }}>
          <Svg width={size + 2 * BEAM_PAD} height={28}>
            <G transform={`translate(${BEAM_PAD} 0)`}>
            <Defs>
              <LinearGradient id={`${uid}bf`} x1={x0} y1="0" x2={x1} y2="0" gradientUnits="userSpaceOnUse">
                <Stop offset="0" stopColor="#4ade80" stopOpacity={0.15} />
                <Stop offset="0.08" stopColor="#4ade80" stopOpacity={0.9} />
                <Stop offset="0.92" stopColor="#4ade80" stopOpacity={0.9} />
                <Stop offset="1" stopColor="#4ade80" stopOpacity={0.15} />
              </LinearGradient>
            </Defs>
            <Line x1={x0} x2={x1} y1={14} y2={14} stroke="#22c55e" strokeWidth={5} strokeOpacity={0.18} />
            <Line x1={x0} x2={x1} y1={14} y2={14} stroke={`url(#${uid}bf)`} strokeWidth={1.4} />
            {[x0, x1].map((x) => (
              <G key={x}>
                <Circle cx={x} cy={14} r={4.5} fill="#4ade80" opacity={0.2} />
                <Rect x={x - 1.5} y={9} width={3} height={10} rx={1} fill="#4ade80" />
              </G>
            ))}
            {latLabel ? <SvgText x={x1 - 4} y={9} textAnchor="end" fontSize={8} fill="#bbf7d0" fontFamily={MONO}>{latLabel}</SvgText> : null}
            </G>
          </Svg>
        </Animated.View>
      )}
    </View>
  );
}

function Trail({ w, h, dir, id }: { w: number; h: number; dir: 'down' | 'up'; id: string }) {
  const lines = Math.floor(h / 3);
  return (
    <Svg width={w} height={h}>
      <Defs>
        <LinearGradient id={id} x1="0" y1="0" x2="0" y2="1">
          <Stop offset="0" stopColor="#22c55e" stopOpacity={dir === 'down' ? 0 : 0.34} />
          <Stop offset="1" stopColor="#22c55e" stopOpacity={dir === 'down' ? 0.34 : 0} />
        </LinearGradient>
      </Defs>
      <Rect width={w} height={h} fill={`url(#${id})`} />
      {/* scan-line texture, fading away from the beam */}
      {Array.from({ length: lines }).map((_, i) => {
        const t = (i * 3) / h;
        return <Rect key={i} y={i * 3} width={w} height={1} fill="#86efac" fillOpacity={0.22 * (dir === 'down' ? t : 1 - t)} />;
      })}
    </Svg>
  );
}

/* ------------------------------------------------------------------ */
/*  Scanner HUD read-out ("<NAME> FOUND")                               */
/* ------------------------------------------------------------------ */

export function ScanReadout({ locked, name, active, offline = false }: { locked: boolean; name: string; active: boolean; offline?: boolean }) {
  const label = `${name.toUpperCase()} FOUND`;
  const [chars, setChars] = useState(0);
  useEffect(() => {
    if (!locked) return;
    const id = setInterval(() => setChars((n) => (n >= label.length ? n : n + 1)), 30); // typewriter
    return () => {
      clearInterval(id);
      setChars(0);
    };
  }, [locked, label]);

  const text = locked ? label.slice(0, Math.max(1, chars)) : offline ? 'DEVICE OFFLINE' : active ? 'SCANNING' : 'NO LOCATION';
  const tone = locked
    ? { border: 'rgba(34,197,94,0.7)', bg: 'rgba(5,46,22,0.8)', dot: '#4ade80', fg: '#86efac' }
    : offline
      ? { border: 'rgba(244,63,94,0.3)', bg: 'rgba(76,5,25,0.3)', dot: 'rgba(244,63,94,0.7)', fg: 'rgba(251,113,133,0.7)' }
      : { border: 'rgba(34,197,94,0.2)', bg: 'rgba(5,46,22,0.3)', dot: active ? 'rgba(34,197,94,0.6)' : '#475569', fg: 'rgba(34,197,94,0.5)' };
  return (
    <View
      accessibilityRole="text"
      accessibilityLiveRegion="polite"
      accessibilityLabel={locked ? label : text}
      style={{
        alignSelf: 'flex-start', maxWidth: '100%', flexDirection: 'row', alignItems: 'flex-start', gap: 8, borderRadius: 6, borderWidth: 1,
        paddingHorizontal: 10, paddingVertical: 6, borderColor: tone.border, backgroundColor: tone.bg,
        shadowColor: '#22c55e', shadowOpacity: locked ? 0.7 : 0, shadowRadius: 9, shadowOffset: { width: 0, height: 0 },
      }}
    >
      <View style={{ marginTop: 5, width: 6, height: 6, borderRadius: 3, backgroundColor: tone.dot }} />
      <Text
        style={{
          flexShrink: 1, fontFamily: MONO, fontSize: 12, fontWeight: '700', letterSpacing: 1.2, lineHeight: 16, color: tone.fg,
          textShadowColor: locked ? 'rgba(74,222,128,0.8)' : 'transparent', textShadowRadius: locked ? 8 : 0,
        }}
      >
        {text}
        {locked && chars < label.length ? '_' : !locked && active ? '…' : ''}
      </Text>
    </View>
  );
}
