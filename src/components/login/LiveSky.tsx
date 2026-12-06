/**
 * Live sky background for the sign-in screen, ported from the web console: the sky as it is right
 * now above the viewer — real stars (Hipparcos, mag ≤ 5), constellation figures, the Milky Way,
 * planets, the Sun and the Moon with its real phase and tilt, coloured by the Sun's altitude
 * (day, golden hour, twilight, night), plus twinkling and the odd meteor.
 *
 * The web version repaints a <canvas> every frame. Here the sky is recomputed every 15 s (it turns
 * 0.06° in that time) and drawn once as SVG; only the twinkle and meteors animate, on the native
 * driver, so the JS thread stays free for the sign-in form.
 */
import { ChevronDown, ChevronUp, MapPin, Telescope } from 'lucide-react-native';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, Animated, AppState, Easing, Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import Svg, { Circle, Defs, G, Line, LinearGradient, Path, RadialGradient, Rect, Stop, Text as SvgText } from 'react-native-svg';
import Moon from '@/components/login/Moon';
import { STARS, LINES, MILKY_WAY } from '@/lib/sky/catalog';
import {
  approximateObserver, chooseFacing, compassName, computeBodies, localSiderealDeg, makeView, project, skyLook, skyPhase, starColor, toHorizontal,
  type Observer, type SkyBodies,
} from '@/lib/sky/sky';
import { C } from '@/lib/theme';

const RECOMPUTE_MS = 15_000;
/** Portrait phones: the horizon sits a little below the middle, roughly where the sign-in form starts. */
const horizonFrac = (w: number, h: number) => (w / h < 0.8 ? 0.64 : 0.9);
/** Stars brighter than this twinkle (animated overlay); fainter ones are drawn in the static SVG. */
const TWINKLE_MAG = 2.5;
const PHASE_LABEL = {
  day: 'Daytime — stars are hidden by daylight',
  golden: 'Golden hour',
  civil: 'Civil twilight — brightest stars appearing',
  nautical: 'Nautical twilight',
  astronomical: 'Astronomical twilight',
  night: 'Night — dark sky',
} as const;
const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
const D2R = Math.PI / 180;

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
/** Opacity of an object of magnitude `mag` under a sky whose faintest visible magnitude is `lim`. */
const visibility = (mag: number, lim: number) => clamp01(lim - mag + 0.4);
const f1 = (n: number) => n.toFixed(1);

function vec(alt: number, az: number): [number, number, number] {
  return [Math.cos(alt * D2R) * Math.sin(az * D2R), Math.cos(alt * D2R) * Math.cos(az * D2R), Math.sin(alt * D2R)];
}
function altaz(v: [number, number, number]): [number, number] {
  const n = Math.hypot(...v);
  return [Math.asin(v[2] / n) / D2R, ((Math.atan2(v[0], v[1]) / D2R) % 360 + 360) % 360];
}

interface StarDot { x: number; y: number; r: number; col: string; a: number; mag: number; name?: string; key: number }

export interface SkyScene {
  w: number;
  h: number;
  date: Date;
  observer: Observer;
  bodies: SkyBodies;
  facing: number;
  look: ReturnType<typeof skyLook>;
  sunAlt: number;
  horizonY: number;
  zenithY: number;
  glowAt: { x: number; y: number };
  sun: { x: number; y: number } | null;
  stars: StarDot[];
  lines: string;
  milkyWay: [string, string, string];
  ground: string;
  horizon: string;
  compass: { x: number; y: number; t: string }[];
  planets: { x: number; y: number; r: number; color: string; name: string; mag: number }[];
  moon: { x: number; y: number; rot: number; size: number } | null;
}

function buildScene(w: number, h: number, observer: Observer, date: Date): SkyScene {
  const lst = localSiderealDeg(date, observer.lon);
  const bodies = computeBodies(date, observer);
  const facing = chooseFacing(bodies, observer.lat);
  const narrow = Math.max(0.5, Math.min(1, w / (0.9 * h)));
  const view = makeView(w, h, observer.lat, w, facing.az, facing.alt0, Math.max(0.35, facing.zoom * narrow), horizonFrac(w, h));
  const sunAlt = bodies.sun.alt;
  const look = skyLook(sunAlt);
  const lim = look.limitingMag;

  // stars
  const stars: StarDot[] = [];
  for (let i = 0; i < STARS.length; i++) {
    const [ra, dec, mag, bv, name] = STARS[i];
    const vis = visibility(mag, lim);
    if (vis <= 0) continue;
    const [alt, az] = toHorizontal(ra, dec, observer.lat, lst);
    if (alt < 0) continue;
    const [x, y, f] = project(view, alt, az);
    if (f < -0.2 || x < -20 || x > w + 20 || y < -20 || y > h + 20) continue;
    stars.push({ x, y, r: Math.max(0.45, 2.3 - 0.4 * mag), col: starColor(bv), a: Math.min(1, Math.max(0.18, 1.05 - 0.17 * mag)) * vis, mag, name: mag < 1.6 && vis > 0.3 ? name : undefined, key: i });
  }

  // constellation figures
  let lines = '';
  for (const seg of LINES) {
    let pen = false;
    for (let k = 0; k < seg.length; k += 2) {
      const [alt, az] = toHorizontal(seg[k], seg[k + 1], observer.lat, lst);
      const [x, y, f] = project(view, alt, az);
      if (f < -0.3 || alt < -5) {
        pen = false;
        continue;
      }
      lines += `${pen ? 'L' : 'M'}${f1(x)} ${f1(y)}`;
      pen = true;
    }
  }

  // Milky Way (three brightness levels)
  const milkyWay: [string, string, string] = ['', '', ''];
  if (lim > 4) {
    for (const [level, ring] of MILKY_WAY) {
      let d = '';
      let ok = true;
      for (let k = 0; k < ring.length; k += 2) {
        const [alt, az] = toHorizontal(ring[k], ring[k + 1], observer.lat, lst);
        const [x, y, f] = project(view, alt, az);
        if (f < -0.6) {
          ok = false;
          break;
        }
        d += `${k ? 'L' : 'M'}${f1(x)} ${f1(y)}`;
      }
      if (ok && d) milkyWay[level] += `${d}Z`;
    }
  }

  // horizon + ground: trace only the half of the sky in front of the viewer
  const hz: [number, number][] = [];
  for (let az = view.az0 - 89; az <= view.az0 + 89; az += 1) {
    const [x, y, f] = project(view, 0, az);
    if (f > 0.02) hz.push([x, y]);
  }
  const horizon = hz.map(([x, y], i) => `${i ? 'L' : 'M'}${f1(x)} ${f1(y)}`).join('');
  const ground = `M-50 ${f1(hz[0][1])}${hz.map(([x, y]) => `L${f1(x)} ${f1(y)}`).join('')}L${w + 50} ${f1(hz[hz.length - 1][1])}L${w + 50} ${h + 50}L-50 ${h + 50}Z`;
  const compass: SkyScene['compass'] = [];
  for (let i = 0; i < 8; i++) {
    const [x, y, f] = project(view, 0, i * 45);
    if (f > 0 && x > 20 && x < w - 20 && y < h + 5) compass.push({ x, y, t: COMPASS[i] });
  }

  // planets
  const planets: SkyScene['planets'] = [];
  for (const p of bodies.planets) {
    if (p.alt < 0) continue;
    const [x, y, f] = project(view, p.alt, p.az);
    if (f < 0 || x < 0 || x > w || y < 0 || y > h) continue;
    planets.push({ x, y, r: Math.max(1.6, 3.2 - 0.45 * p.mag), color: p.color, name: p.name, mag: p.mag });
  }

  // Sun
  const [gx, gy] = project(view, Math.max(0, sunAlt), bodies.sun.az);
  const [ux, uy, uf] = project(view, sunAlt, bodies.sun.az);
  const sun = sunAlt > -1 && uf > 0 && ux > -200 && ux < w + 200 && uy > -200 && uy < h + 200 ? { x: ux, y: uy } : null;

  // Moon: the lit limb points toward the Sun along the great circle Moon → Sun
  let moon: SkyScene['moon'] = null;
  const m = bodies.moon;
  const [mx, my, mf] = project(view, m.alt, m.az);
  const size = Math.round(Math.max(48, Math.min(84, w * 0.15)));
  if (m.alt > -0.3 && mf > 0 && mx > -size && mx < w + size && my > -size && my < h) {
    const mv = vec(m.alt, m.az);
    const sv = vec(bodies.sun.alt, bodies.sun.az);
    const dot = mv[0] * sv[0] + mv[1] * sv[1] + mv[2] * sv[2];
    const t: [number, number, number] = [sv[0] - dot * mv[0], sv[1] - dot * mv[1], sv[2] - dot * mv[2]];
    const tn = Math.hypot(...t) || 1;
    const [palt, paz] = altaz([mv[0] + (0.04 * t[0]) / tn, mv[1] + (0.04 * t[1]) / tn, mv[2] + (0.04 * t[2]) / tn]);
    const [px, py] = project(view, palt, paz);
    const towardSun = (Math.atan2(py - my, px - mx) * 180) / Math.PI;
    moon = { x: mx, y: my, rot: m.phaseDeg < 180 ? towardSun : towardSun + 180, size };
  }

  return {
    w, h, date, observer, bodies, facing: view.az0, look, sunAlt,
    horizonY: project(view, 0, view.az0)[1],
    zenithY: project(view, 90, view.az0)[1],
    glowAt: { x: gx, y: gy },
    sun, stars, lines, milkyWay, ground, horizon, compass, planets, moon,
  };
}

/** Sky for the current screen size; recomputed every 15 s while the app is in the foreground. */
export function useLiveSky(): SkyScene | null {
  const { width: w, height: h } = useWindowDimensions();
  const [observer] = useState(approximateObserver);
  const [date, setDate] = useState(() => new Date());
  useEffect(() => {
    let id: ReturnType<typeof setInterval> | undefined;
    const start = () => {
      setDate(new Date());
      id = setInterval(() => setDate(new Date()), RECOMPUTE_MS);
    };
    const stop = () => id && clearInterval(id);
    start();
    const sub = AppState.addEventListener('change', (st) => {
      stop();
      if (st === 'active') start();
    });
    return () => {
      stop();
      sub.remove();
    };
  }, []);
  return useMemo(() => {
    try {
      return buildScene(w, h, observer, date);
    } catch {
      return null; // never block sign-in over a decorative background
    }
  }, [w, h, observer, date]);
}

function useReducedMotion() {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    AccessibilityInfo.isReduceMotionEnabled().then(setReduced).catch(() => {});
    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduced);
    return () => sub.remove();
  }, []);
  return reduced;
}

/* ------------------------------------------------------------------ */
/*  Background                                                          */
/* ------------------------------------------------------------------ */

export function SkyBackground({ sky }: { sky: SkyScene | null }) {
  const reduced = useReducedMotion();
  if (!sky) return null;
  const { w, h, look, sunAlt } = sky;
  const lim = look.limitingMag;
  const mwFade = clamp01((lim - 4) / 1.5);
  const lineFade = clamp01((lim - 2.5) / 2);
  const meteorFade = clamp01((lim - 3.5) / 1.5);
  const shade = clamp01((sunAlt + 6) / 12) * 0.45;
  const d = clamp01((sunAlt + 6) / 12);
  const low = clamp01(1 - sunAlt / 12);
  const glare = sky.sun ? { R: Math.max(w, h) * (0.22 - 0.08 * low), core: low > 0.5 ? '255,170,90' : '255,244,214' } : null;
  const rgba = (rgb: string) => `rgb(${rgb})`;
  const twinkling = reduced ? [] : sky.stars.filter((s) => s.mag < TWINKLE_MAG);
  const steady = reduced ? sky.stars : sky.stars.filter((s) => s.mag >= TWINKLE_MAG);

  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill} accessible accessibilityLabel={`Sky now, facing ${compassName(sky.facing)}`}>
      <Svg width={w} height={h}>
        <Defs>
          <LinearGradient id="skyg" x1="0" y1={Math.min(sky.zenithY, 0)} x2="0" y2={sky.horizonY} gradientUnits="userSpaceOnUse">
            <Stop offset="0" stopColor={look.zenith} />
            <Stop offset="1" stopColor={look.horizon} />
          </LinearGradient>
          <RadialGradient id="glow" cx={sky.glowAt.x} cy={sky.glowAt.y} r={Math.max(w, h) * 0.8} gradientUnits="userSpaceOnUse">
            <Stop offset="0" stopColor={rgba(look.glow)} stopOpacity={look.glowStrength} />
            <Stop offset="0.35" stopColor={rgba(look.glow)} stopOpacity={look.glowStrength * 0.35} />
            <Stop offset="1" stopColor={rgba(look.glow)} stopOpacity={0} />
          </RadialGradient>
          <RadialGradient id="shade" cx={w * 0.25} cy={h * 0.14} r={Math.max(w, h) * 0.55} gradientUnits="userSpaceOnUse">
            <Stop offset="0" stopColor="#050a14" stopOpacity={shade} />
            <Stop offset="1" stopColor="#050a14" stopOpacity={0} />
          </RadialGradient>
          <LinearGradient id="ground" x1="0" y1={h * 0.6} x2="0" y2={h} gradientUnits="userSpaceOnUse">
            <Stop offset="0" stopColor={`rgb(${Math.round(3 + 9 * d)},${Math.round(7 + 18 * d)},${Math.round(14 + 16 * d)})`} stopOpacity={0.97} />
            <Stop offset="1" stopColor={`rgb(${Math.round(2 + 4 * d)},${Math.round(4 + 8 * d)},${Math.round(9 + 8 * d)})`} />
          </LinearGradient>
          {sky.stars.filter((s) => s.mag < 1.2).map((s) => (
            <RadialGradient key={s.key} id={`sg${s.key}`} cx="50%" cy="50%" r="50%">
              <Stop offset="0" stopColor={rgba(s.col)} stopOpacity={0.3} />
              <Stop offset="1" stopColor={rgba(s.col)} stopOpacity={0} />
            </RadialGradient>
          ))}
          {sky.planets.map((p) => (
            <RadialGradient key={p.name} id={`pg${p.name}`} cx="50%" cy="50%" r="50%">
              <Stop offset="0" stopColor={p.color} stopOpacity={0.66} />
              <Stop offset="1" stopColor={p.color} stopOpacity={0} />
            </RadialGradient>
          ))}
          {glare && (
            <RadialGradient id="sun" cx="50%" cy="50%" r="50%">
              <Stop offset="0" stopColor="rgb(255,250,235)" stopOpacity={0.85 - 0.3 * low} />
              <Stop offset="0.08" stopColor={rgba(glare.core)} stopOpacity={0.45 - 0.1 * low} />
              <Stop offset="0.3" stopColor={rgba(glare.core)} stopOpacity={0.12} />
              <Stop offset="1" stopColor={rgba(glare.core)} stopOpacity={0} />
            </RadialGradient>
          )}
        </Defs>

        {/* daylight sky, faded in with the Sun (night keeps the app's own background) */}
        {look.daylight > 0 && (
          <G opacity={look.daylight}>
            <Rect width={w} height={h} fill="url(#skyg)" />
            {look.glowStrength > 0 && <Rect width={w} height={h} fill="url(#glow)" />}
            {shade > 0 && <Rect width={w} height={h} fill="url(#shade)" />}
          </G>
        )}

        {mwFade > 0 && (
          <G opacity={mwFade}>
            {sky.milkyWay.map((p, i) => (p ? <Path key={i} d={p} fill="rgb(205,215,255)" fillOpacity={[0.022, 0.03, 0.04][i]} fillRule="evenodd" /> : null))}
          </G>
        )}
        {lineFade > 0 && sky.lines ? <Path d={sky.lines} stroke="rgb(125,211,252)" strokeOpacity={0.13 * lineFade} strokeWidth={0.7} fill="none" /> : null}

        {steady.map((s) => (
          <Circle key={s.key} cx={s.x} cy={s.y} r={s.r} fill={rgba(s.col)} fillOpacity={s.a} />
        ))}
        {sky.stars.filter((s) => s.mag < 1.2).map((s) => (
          <Circle key={`g${s.key}`} cx={s.x} cy={s.y} r={s.r * 6} fill={`url(#sg${s.key})`} />
        ))}
        {sky.stars.filter((s) => s.name).map((s) => (
          <SvgText key={`n${s.key}`} x={s.x + s.r + 5} y={s.y + 3} fontSize={10} fill="rgb(148,163,184)" fillOpacity={0.5}>{s.name}</SvgText>
        ))}

        {/* planets — in daylight only a faint marker so their position is still known */}
        {sky.planets.map((p) => {
          const vis = visibility(p.mag, lim);
          return (
            <G key={p.name} opacity={Math.max(vis, 0.28)}>
              {vis > 0.2 ? (
                <>
                  <Circle cx={p.x} cy={p.y} r={p.r * 5} fill={`url(#pg${p.name})`} />
                  <Circle cx={p.x} cy={p.y} r={p.r} fill={p.color} />
                </>
              ) : (
                <Circle cx={p.x} cy={p.y} r={4} stroke="rgba(255,255,255,0.9)" strokeWidth={1} fill="none" />
              )}
              <SvgText x={p.x + Math.max(p.r, 4) + 6} y={p.y + 4} fontSize={11} fontWeight="600" fill="rgba(226,232,240,0.85)">{p.name}</SvgText>
            </G>
          );
        })}

        {sky.sun && glare && (
          <G>
            <Circle cx={sky.sun.x} cy={sky.sun.y} r={glare.R} fill="url(#sun)" />
            <Circle cx={sky.sun.x} cy={sky.sun.y} r={15} fill={low > 0.5 ? '#ffd9a0' : '#fff6dc'} />
            <Circle cx={sky.sun.x} cy={sky.sun.y} r={11} fill="#fffef8" />
            <SvgText x={sky.sun.x + 22} y={sky.sun.y + 4} fontSize={11} fontWeight="600" fill="rgba(15,23,42,0.75)">Sun</SvgText>
          </G>
        )}

        <Path d={sky.ground} fill="url(#ground)" />
        <Path d={sky.horizon} stroke="rgba(94,234,212,0.18)" strokeWidth={1} fill="none" />
        {sky.compass.map((c) => (
          <SvgText key={c.t} x={c.x} y={c.y - 7} fontSize={10} fontWeight="600" fill="rgba(94,234,212,0.45)" textAnchor="middle">{c.t}</SvgText>
        ))}
      </Svg>

      {twinkling.map((s) => <Twinkle key={s.key} star={s} />)}

      {sky.moon && (
        <View
          style={{
            position: 'absolute',
            left: sky.moon.x - sky.moon.size * 0.95,
            top: sky.moon.y - sky.moon.size * 0.95,
            opacity: 1 - 0.25 * clamp01((sunAlt + 6) / 12),
            transform: [{ rotate: `${sky.moon.rot}deg` }],
          }}
        >
          <Moon size={sky.moon.size} phaseDeg={sky.bodies.moon.phaseDeg} illumination={sky.bodies.moon.illumination} />
        </View>
      )}

      {!reduced && meteorFade > 0 && <Meteors w={w} h={h} fade={meteorFade} horizonY={sky.horizonY} />}
    </View>
  );
}

/** Bright star with a slow native-driver twinkle. */
function Twinkle({ star }: { star: StarDot }) {
  const [v] = useState(() => new Animated.Value(1));
  useEffect(() => {
    const dur = 900 + (star.key % 7) * 260;
    const loop = Animated.loop(
      Animated.sequence([
        Animated.delay((star.key * 137) % 1500),
        Animated.timing(v, { toValue: 0.62, duration: dur, easing: Easing.inOut(Easing.sin), useNativeDriver: true }),
        Animated.timing(v, { toValue: 1, duration: dur, easing: Easing.inOut(Easing.sin), useNativeDriver: true }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [v, star.key]);
  const r = star.r;
  return (
    <Animated.View
      style={{ position: 'absolute', left: star.x - r, top: star.y - r, width: r * 2, height: r * 2, borderRadius: r, backgroundColor: `rgb(${star.col})`, opacity: Animated.multiply(v, star.a) }}
    />
  );
}

interface MeteorSpec { id: number; x: number; y: number; angle: number; dist: number; len: number; width: number; life: number }

/** Decorative meteors: each streak is a gradient line flown across the sky on the native driver. */
function Meteors({ w, h, fade, horizonY }: { w: number; h: number; fade: number; horizonY: number }) {
  const [list, setList] = useState<MeteorSpec[]>([]);
  const seq = useRef(0);
  useEffect(() => {
    let t: ReturnType<typeof setTimeout>;
    let active = AppState.currentState === 'active';
    const spawn = () => {
      if (active) {
        const burst = Math.random() < 0.22 ? 2 + Math.floor(Math.random() * 2) : 1;
        const add: MeteorSpec[] = Array.from({ length: burst }, () => {
          const speed = 650 + Math.random() * 750;
          const life = 0.55 + Math.random() * 0.75;
          return {
            id: ++seq.current,
            x: w * (0.15 + Math.random()),
            y: -40 + Math.random() * Math.min(h * 0.4, horizonY * 0.6),
            angle: Math.PI * 0.79 + (Math.random() - 0.5) * 0.12,
            dist: speed * life,
            len: 70 + Math.random() * 150,
            width: 1 + Math.random() * 1.4,
            life,
          };
        });
        setList((l) => [...l.slice(-6), ...add]);
      }
      t = setTimeout(spawn, 900 + Math.random() * 3200);
    };
    t = setTimeout(spawn, 1500);
    const sub = AppState.addEventListener('change', (st) => (active = st === 'active'));
    return () => {
      clearTimeout(t);
      sub.remove();
    };
  }, [w, h, horizonY]);
  const remove = useCallback((id: number) => setList((l) => l.filter((x) => x.id !== id)), []);
  return (
    <>
      {list.map((m) => (
        <Meteor key={m.id} m={m} fade={fade} onDone={remove} />
      ))}
    </>
  );
}

function Meteor({ m, fade, onDone }: { m: MeteorSpec; fade: number; onDone: (id: number) => void }) {
  const [p] = useState(() => new Animated.Value(0));
  useEffect(() => {
    const a = Animated.timing(p, { toValue: 1, duration: m.life * 1000, easing: Easing.linear, useNativeDriver: true });
    a.start(({ finished }) => finished && onDone(m.id));
    return () => a.stop();
  }, [p, m.life, m.id, onDone]);
  const dx = Math.cos(m.angle) * m.dist;
  const dy = Math.sin(m.angle) * m.dist;
  const deg = (m.angle * 180) / Math.PI;
  const gid = `mt${m.id}`;
  // the streak is drawn with its head at the right end, then rotated to the direction of travel
  return (
    <Animated.View
      style={{
        position: 'absolute',
        left: m.x - m.len,
        top: m.y - 2,
        width: m.len,
        height: 4,
        opacity: p.interpolate({ inputRange: [0, 0.3, 0.7, 1], outputRange: [0, fade, fade, 0] }),
        transform: [
          { translateX: p.interpolate({ inputRange: [0, 1], outputRange: [0, dx] }) },
          { translateY: p.interpolate({ inputRange: [0, 1], outputRange: [0, dy] }) },
          { translateX: m.len / 2 },
          { rotate: `${deg}deg` },
          { translateX: -m.len / 2 },
        ],
      }}
    >
      <Svg width={m.len} height={4}>
        <Defs>
          <LinearGradient id={gid} x1="0" y1="0" x2="1" y2="0">
            <Stop offset="0" stopColor="rgb(45,212,191)" stopOpacity={0} />
            <Stop offset="0.75" stopColor="rgb(204,251,241)" stopOpacity={0.6} />
            <Stop offset="1" stopColor="#ffffff" stopOpacity={1} />
          </LinearGradient>
        </Defs>
        <Line x1={0} y1={2} x2={m.len} y2={2} stroke={`url(#${gid})`} strokeWidth={m.width} strokeLinecap="round" />
      </Svg>
    </Animated.View>
  );
}

/* ------------------------------------------------------------------ */
/*  Details card                                                        */
/* ------------------------------------------------------------------ */

export function SkyInfo({ sky }: { sky: SkyScene | null }) {
  const [open, setOpen] = useState(false);
  if (!sky) return null;
  const { bodies, observer, sunAlt } = sky;
  const fmtTime = (d?: Date) => (d ? d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }) : '');
  const upPlanets = bodies.planets.filter((p) => p.alt > 0).map((p) => p.name);
  const moon = bodies.moon;
  const Chevron = open ? ChevronUp : ChevronDown;
  return (
    <Pressable
      onPress={() => setOpen((o) => !o)}
      accessibilityRole="button"
      accessibilityState={{ expanded: open }}
      accessibilityLabel="Live sky details"
      style={{ alignSelf: 'flex-start', maxWidth: '100%', borderRadius: 10, borderWidth: 1, borderColor: 'rgba(255,255,255,0.1)', backgroundColor: 'rgba(5,10,20,0.7)', paddingHorizontal: 10, paddingVertical: 7 }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        <Telescope size={13} color={C.brandSoft} />
        <Text style={{ fontSize: 11.5, fontWeight: '600', color: C.textDim }}>Live sky · {fmtTime(sky.date)}</Text>
        <Text style={{ fontSize: 11, color: 'rgba(252,211,77,0.8)' }}>· {PHASE_LABEL[skyPhase(sunAlt)].split(' — ')[0]}</Text>
        <Chevron size={13} color={C.faint} />
      </View>
      {open && (
        <View style={{ marginTop: 6, gap: 2 }}>
          <View style={{ flexDirection: 'row', gap: 4 }}>
            <MapPin size={11} color={C.muted} style={{ marginTop: 2 }} />
            <Text style={st.line}>
              {observer.label} (approx. from time zone) · facing {compassName(sky.facing)}
            </Text>
          </View>
          <Text style={st.line}>
            {upPlanets.length ? `Planets up: ${upPlanets.join(', ')}` : 'No bright planets above the horizon'}
            {upPlanets.length > 0 && sunAlt > 0 ? ' (faint markers — hidden by daylight)' : ''}
          </Text>
          <Text style={st.line}>
            Moon: {moon.name}, {Math.round(moon.illumination * 100)}% ·{' '}
            {moon.alt > 0 ? `${Math.round(moon.alt)}° up, ${compassName(moon.az)}${sky.moon ? '' : ' (out of view)'}` : moon.rise ? `rises ${fmtTime(moon.rise)}` : 'below horizon'}
          </Text>
          <Text style={st.line}>
            Sun: {sunAlt > 0 ? `${Math.round(sunAlt)}° up, ${compassName(bodies.sun.az)}` : 'below horizon'}
            {sunAlt > 0 ? (bodies.sun.set ? ` · sets ${fmtTime(bodies.sun.set)}` : '') : bodies.sun.rise ? ` · rises ${fmtTime(bodies.sun.rise)}` : ''}
          </Text>
          <Text style={[st.line, { color: 'rgba(252,211,77,0.8)' }]}>{PHASE_LABEL[skyPhase(sunAlt)]}</Text>
          <Text style={{ marginTop: 2, fontSize: 10, color: C.faint }}>Computed on this phone — location is never sent anywhere.</Text>
        </View>
      )}
    </Pressable>
  );
}

const st = StyleSheet.create({ line: { flexShrink: 1, fontSize: 11, lineHeight: 16, color: C.muted } });
