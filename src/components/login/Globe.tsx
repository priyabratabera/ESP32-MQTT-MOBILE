/**
 * The Earth as it is right now, seen from directly above the viewer's location (the same location the
 * live sky uses) — ported from the web console's login globe. The day/night boundary (with civil,
 * nautical and astronomical twilight) and the sub-solar point come from the Sun's real position.
 * Rendered as an SVG group inside the network scene.
 */
import * as Astro from 'astronomy-engine';
import { geoCircle, geoDistance, geoGraticule10, geoOrthographic, geoPath } from 'd3-geo';
import { useEffect, useMemo, useState } from 'react';
import { AppState } from 'react-native';
import { Circle, ClipPath, Defs, G, LinearGradient, Path, RadialGradient, Rect, Stop, Text as SvgText, TSpan } from 'react-native-svg';
import { feature } from 'topojson-client';
import type { GeometryCollection, Topology } from 'topojson-specification';
import landTopo from 'world-atlas/land-110m.json';
import { approximateObserver } from '@/lib/sky/sky';
import RealSatellites, { type SatPick } from './RealSatellites';

/** The terminator moves 0.25° of longitude a minute, so refreshing every 30 s keeps it exact at this size. */
const REFRESH_MS = 30_000;

let landCache: ReturnType<typeof feature> | null = null;
const land = () => {
  if (!landCache) {
    const topo = landTopo as unknown as Topology<{ land: GeometryCollection }>;
    landCache = feature(topo, topo.objects.land);
  }
  return landCache;
};
const graticule = geoGraticule10();

/** Night shading: nested caps around the anti-solar point at the sunset / −6° / −12° / −18° boundaries. */
const NIGHT_BANDS = [
  { radius: 90.8, opacity: 0.3 },
  { radius: 84, opacity: 0.25 },
  { radius: 78, opacity: 0.25 },
  { radius: 72, opacity: 0.3 },
];
const DAY_GLOW = [60, 40, 22];

/** Point on Earth where the Sun is directly overhead right now. [lon, lat] in degrees. */
function subsolarPoint(date: Date): [number, number] {
  const eq = Astro.Equator(Astro.Body.Sun, date, new Astro.Observer(0, 0, 0), true, true);
  const gast = Astro.SiderealTime(date);
  let lon = (eq.ra - gast) * 15;
  lon = ((((lon + 180) % 360) + 360) % 360) - 180;
  return [lon, eq.dec];
}

function sunAltitudeAt(lat: number, lon: number, date: Date) {
  const obs = new Astro.Observer(lat, lon, 0);
  const eq = Astro.Equator(Astro.Body.Sun, date, obs, true, true);
  return Astro.Horizon(date, obs, eq.ra, eq.dec, 'normal').altitude;
}

function phaseOf(alt: number) {
  if (alt > 0) return 'day';
  if (alt > -6) return 'twilight';
  if (alt > -12) return 'dusk';
  return 'night';
}

export function useEarthNow() {
  const [observer] = useState(approximateObserver);
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    let t: ReturnType<typeof setInterval> | undefined;
    const start = () => {
      setNow(new Date());
      t = setInterval(() => setNow(new Date()), REFRESH_MS);
    };
    start();
    const sub = AppState.addEventListener('change', (st) => {
      if (t) clearInterval(t);
      if (st === 'active') start();
    });
    return () => {
      if (t) clearInterval(t);
      sub.remove();
    };
  }, []);
  return { observer, now };
}

export default function Globe({ cx, cy, r, textScale = 1, onPickSatellite }: { cx: number; cy: number; r: number; textScale?: number; onPickSatellite?: (s: SatPick | null) => void }) {
  const { observer, now } = useEarthNow();
  const centre = useMemo<[number, number]>(() => [observer.lon, observer.lat], [observer]);

  const shapes = useMemo(() => {
    const projection = geoOrthographic().scale(r).translate([cx, cy]).clipAngle(90).precision(0.5).rotate([-centre[0], -centre[1], 0]);
    const path = geoPath(projection).digits(1);
    const sub = subsolarPoint(now);
    const anti: [number, number] = [sub[0] + 180, -sub[1]];
    return {
      land: path(land()) ?? '',
      grid: path(graticule) ?? '',
      night: NIGHT_BANDS.map((b) => ({ d: path(geoCircle().center(anti).radius(b.radius)()) ?? '', opacity: b.opacity })),
      glow: DAY_GLOW.map((radius) => ({ d: path(geoCircle().center(sub).radius(radius)()) ?? '', opacity: 0.045 })),
      sun: geoDistance(sub, centre) < Math.PI / 2 - 0.02 ? projection(sub) : null,
      sub,
      sunAlt: sunAltitudeAt(observer.lat, observer.lon, now),
    };
  }, [cx, cy, r, now, observer, centre]);

  const place = observer.label;
  const phase = phaseOf(shapes.sunAlt);
  const fs = 9.5 * textScale;

  return (
    <G>
      <Defs>
        <RadialGradient id="earth-atmo" cx="50%" cy="50%" r="50%">
          <Stop offset="0.82" stopColor="#5eead4" stopOpacity={0} />
          <Stop offset="0.9" stopColor="#5eead4" stopOpacity={0.28} />
          <Stop offset="0.95" stopColor="#38bdf8" stopOpacity={0.12} />
          <Stop offset="1" stopColor="#38bdf8" stopOpacity={0} />
        </RadialGradient>
        <RadialGradient id="earth-ocean" cx="50%" cy="50%" r="60%">
          <Stop offset="0" stopColor="#13507a" />
          <Stop offset="0.6" stopColor="#0b3557" />
          <Stop offset="1" stopColor="#051a30" />
        </RadialGradient>
        <LinearGradient id="earth-land" x1="0" y1="0" x2="1" y2="1">
          <Stop offset="0" stopColor="#3fb58f" />
          <Stop offset="0.5" stopColor="#2a8f6f" />
          <Stop offset="1" stopColor="#1d6b55" />
        </LinearGradient>
        <RadialGradient id="earth-sun" cx="50%" cy="50%" r="50%">
          <Stop offset="0" stopColor="#fff7d6" />
          <Stop offset="0.35" stopColor="#fde68a" stopOpacity={0.9} />
          <Stop offset="1" stopColor="#fbbf24" stopOpacity={0} />
        </RadialGradient>
        <ClipPath id="earth-clip">
          <Circle cx={cx} cy={cy} r={r} />
        </ClipPath>
      </Defs>

      <Circle cx={cx} cy={cy} r={r * 1.14} fill="url(#earth-atmo)" />
      <Circle cx={cx} cy={cy} r={r} fill="url(#earth-ocean)" />
      <G clipPath="url(#earth-clip)">
        <Path d={shapes.grid} fill="none" stroke="#5eead4" strokeOpacity={0.14} strokeWidth={0.6} />
        <Path d={shapes.land} fill="url(#earth-land)" fillOpacity={0.92} stroke="#99f6e4" strokeOpacity={0.35} strokeWidth={0.5} />
        {shapes.glow.map((g, i) => <Path key={`g${i}`} d={g.d} fill="#fef9c3" fillOpacity={g.opacity} />)}
        {shapes.night.map((n, i) => <Path key={`n${i}`} d={n.d} fill="#020617" fillOpacity={n.opacity} />)}
        {shapes.sun && (
          <G>
            <Circle cx={shapes.sun[0]} cy={shapes.sun[1]} r={16} fill="url(#earth-sun)" opacity={0.55} />
            <Circle cx={shapes.sun[0]} cy={shapes.sun[1]} r={3.2} fill="#fff7d6" />
          </G>
        )}
      </G>
      <Circle cx={cx} cy={cy} r={r} fill="none" stroke="#5eead4" strokeOpacity={0.45} strokeWidth={1} />

      {/* viewer's location — the globe is centred on it (its pulse is animated by the scene) */}
      <Circle cx={cx} cy={cy} r={4.5} fill="#fb7185" stroke="#fff1f2" strokeWidth={1.5} />
      <G transform={`translate(${cx + 10} ${cy - 10})`}>
        <Rect x={0} y={-11 * textScale} width={(place.length * 6.2 + phase.length * 5.6 + 22) * textScale} height={16 * textScale} rx={4} fill="#020617" fillOpacity={0.72} stroke="#fda4af" strokeOpacity={0.35} />
        <SvgText x={6} y={0.5 * textScale} fontSize={fs} fill="#ffe4e6" fontWeight="600">
          {place}
          <TSpan fill="#94a3b8" fontWeight="400">{` · ${phase}`}</TSpan>
        </SvgText>
      </G>

      {/* real satellites at their actual position and altitude (SGP4 from CelesTrak elements) */}
      <RealSatellites cx={cx} cy={cy} r={r} centre={centre} subsolar={shapes.sub} textScale={textScale} onPick={onPickSatellite} />
    </G>
  );
}
