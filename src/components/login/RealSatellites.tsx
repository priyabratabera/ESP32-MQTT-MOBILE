/**
 * Real satellites (ISS, Tiangong, Hubble, Earth-observation and weather satellites) drawn at their
 * actual position and altitude around the login globe, propagated live with SGP4 from CelesTrak TLEs —
 * ported from the web console. Parts of an orbit behind the Earth are hidden; satellites in Earth's
 * shadow are drawn dimmed. Tap a satellite for its live details (the web version shows them on hover).
 */
import { geoDistance, geoOrthographic } from 'd3-geo';
import { useEffect, useMemo, useState } from 'react';
import { AppState } from 'react-native';
import { Circle, G, Line, Path, Rect, Text as SvgText, TSpan } from 'react-native-svg';
import { degreesLat, degreesLong, eciToGeodetic, gstime, propagate, twoline2satrec, type SatRec } from 'satellite.js';
import { loadSatellites } from '@/lib/satellites';

const EARTH_KM = 6371;
const TICK_MS = 1000;
/** Orbit trail: from 30 min ago to 60 min ahead (about one LEO orbit), sampled every minute. */
const TRACK_PAST_MIN = 30;
const TRACK_AHEAD_MIN = 60;
const TRACK_REFRESH_MS = 60_000;
const HIGHLIGHT = 'ISS';

interface Sat { id: number; name: string; rec: SatRec }
interface Fix { lon: number; lat: number; h: number; speed: number }
/** Live details of a tapped satellite. */
export interface SatPick { id: number; name: string; text: string }

function locate(rec: SatRec, at: Date): Fix | null {
  const pv = propagate(rec, at);
  if (!pv || !pv.position || typeof pv.position === 'boolean') return null;
  const g = eciToGeodetic(pv.position, gstime(at));
  const v = pv.velocity && typeof pv.velocity !== 'boolean' ? Math.hypot(pv.velocity.x, pv.velocity.y, pv.velocity.z) : 0;
  return { lon: degreesLong(g.longitude), lat: degreesLat(g.latitude), h: g.height, speed: v };
}

/** True when the satellite is inside Earth's shadow (cylindrical model), given the sub-solar point. */
function inShadow(f: Fix, sub: [number, number]) {
  const rad = Math.PI / 180;
  const unit = (lon: number, lat: number) => [Math.cos(lat * rad) * Math.cos(lon * rad), Math.cos(lat * rad) * Math.sin(lon * rad), Math.sin(lat * rad)];
  const s = unit(sub[0], sub[1]);
  const p = unit(f.lon, f.lat).map((c) => c * (EARTH_KM + f.h));
  const along = p[0] * s[0] + p[1] * s[1] + p[2] * s[2];
  if (along >= 0) return false;
  const perp = Math.hypot(p[0] - along * s[0], p[1] - along * s[1], p[2] - along * s[2]);
  return perp < EARTH_KM;
}

export function describe(name: string, f: Fix, dark: boolean) {
  return `${name} (live) · ${f.h.toFixed(0)} km up · ${(f.speed * 3600).toLocaleString(undefined, { maximumFractionDigits: 0 })} km/h · over ${Math.abs(f.lat).toFixed(1)}°${f.lat >= 0 ? 'N' : 'S'} ${Math.abs(f.lon).toFixed(1)}°${f.lon >= 0 ? 'E' : 'W'}${dark ? ' · in Earth’s shadow' : ' · sunlit'}`;
}

/** Text with a dark outline behind it (SVG paint-order, which React Native SVG lacks). */
function Outlined({ x, y, anchor, size, bold, prefix, children: [text, fill] }: { x: number; y: number; anchor: 'start' | 'middle' | 'end'; size: number; bold?: boolean; prefix?: [string, string]; children: [string, string] }) {
  const common = { x, y, textAnchor: anchor, fontSize: size, fontWeight: bold ? '600' : '400' } as const;
  return (
    <G>
      <SvgText {...common} fill="none" stroke="#020617" strokeWidth={3} strokeOpacity={0.85} strokeLinejoin="round">
        {prefix?.[0]}
        {text}
      </SvgText>
      <SvgText {...common} fill={fill}>
        {prefix && <TSpan fill={prefix[1]}>{prefix[0]}</TSpan>}
        {text}
      </SvgText>
    </G>
  );
}

export default function RealSatellites({
  cx, cy, r, centre, subsolar, textScale = 1, onPick,
}: { cx: number; cy: number; r: number; centre: [number, number]; subsolar: [number, number] | null; textScale?: number; onPick?: (s: SatPick | null) => void }) {
  const [sats, setSats] = useState<Sat[]>([]);
  const [now, setNow] = useState(() => new Date());
  const [trackAt, setTrackAt] = useState(() => new Date());
  const [picked, setPicked] = useState<number | null>(null);

  useEffect(() => {
    let alive = true;
    loadSatellites()
      .then((tles) => alive && setSats(tles.map((t) => ({ id: t.id, name: t.name, rec: twoline2satrec(t.line1, t.line2) }))))
      .catch(() => {}); // decorative: without data the globe simply shows no satellites
    let t: ReturnType<typeof setInterval> | undefined;
    let tr: ReturnType<typeof setInterval> | undefined;
    const start = () => {
      setNow(new Date());
      setTrackAt(new Date());
      t = setInterval(() => setNow(new Date()), TICK_MS);
      tr = setInterval(() => setTrackAt(new Date()), TRACK_REFRESH_MS);
    };
    const stop = () => {
      if (t) clearInterval(t);
      if (tr) clearInterval(tr);
    };
    start();
    const sub = AppState.addEventListener('change', (st) => {
      stop();
      if (st === 'active') start();
    });
    return () => {
      alive = false;
      stop();
      sub.remove();
    };
  }, []);

  const projection = useMemo(() => geoOrthographic().scale(r).translate([cx, cy]).rotate([-centre[0], -centre[1], 0]), [cx, cy, r, centre]);

  /** Screen position of a point at altitude h, or null when the Earth hides it. */
  const toScreen = useMemo(
    () => (f: Fix): [number, number] | null => {
      const p = projection([f.lon, f.lat]);
      if (!p) return null;
      const k = 1 + f.h / EARTH_KM;
      const x = cx + (p[0] - cx) * k;
      const y = cy + (p[1] - cy) * k;
      const front = geoDistance([f.lon, f.lat], centre) < Math.PI / 2;
      if (!front && Math.hypot(x - cx, y - cy) < r) return null;
      return [x, y];
    },
    [projection, cx, cy, r, centre],
  );

  const tracks = useMemo(
    () =>
      sats.map((s) => {
        const runs: string[] = [];
        let run: [number, number][] = [];
        const flush = () => {
          if (run.length > 1) runs.push(run.map((q, i) => `${i ? 'L' : 'M'}${q[0].toFixed(1)} ${q[1].toFixed(1)}`).join(''));
          run = [];
        };
        for (let m = -TRACK_PAST_MIN; m <= TRACK_AHEAD_MIN; m++) {
          const f = locate(s.rec, new Date(trackAt.getTime() + m * 60_000));
          const p = f && toScreen(f);
          if (p) run.push(p);
          else flush();
        }
        flush();
        return { id: s.id, main: s.name === HIGHLIGHT, d: runs.join(' ') };
      }),
    [sats, trackAt, toScreen],
  );

  const fixes = sats.map((s) => {
    const f = locate(s.rec, now);
    return { s, f, p: f ? toScreen(f) : null, dark: f && subsolar ? inShadow(f, subsolar) : false };
  });

  // keep the tapped satellite's details live
  const pickedFix = fixes.find((x) => x.s.id === picked && x.f && x.p);
  const pickedText = pickedFix?.f ? describe(pickedFix.s.name, pickedFix.f, pickedFix.dark) : null;
  useEffect(() => {
    onPick?.(picked !== null && pickedText ? { id: picked, name: pickedFix!.s.name, text: pickedText } : null);
  }, [picked, pickedText]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!sats.length) return null;
  const fs = textScale;

  return (
    <G>
      {tracks.map((t) =>
        t.d ? (
          <Path key={`t${t.id}`} d={t.d} fill="none" stroke={t.main ? '#fcd34d' : '#67e8f9'} strokeOpacity={t.main ? 0.75 : 0.4} strokeWidth={t.main ? 1.4 : 1} strokeDasharray={t.main ? '4 3' : '3 4'} />
        ) : null,
      )}
      {fixes.map(({ s, f, p, dark }) => {
        if (!f || !p) return null;
        const main = s.name === HIGHLIGHT;
        const colour = main ? '#fde68a' : '#a5f3fc';
        const left = p[0] < cx;
        const k = (main ? 1.5 : 1.1) * Math.min(1.4, fs);
        return (
          <G key={s.id} opacity={dark ? 0.75 : 1} onPress={() => setPicked((x) => (x === s.id ? null : s.id))}>
            <Circle cx={p[0]} cy={p[1]} r={16} fill="#000" fillOpacity={0.001} />
            <Circle cx={p[0]} cy={p[1]} r={(main ? 9 : 6.5) * Math.min(1.4, fs)} fill={colour} fillOpacity={picked === s.id ? 0.4 : main ? 0.22 : 0.14} />
            {/* satellite glyph: body + two solar panels */}
            <G transform={`translate(${p[0]} ${p[1]}) scale(${k}) rotate(-30)`}>
              <Rect x={-7} y={-1.6} width={4.6} height={3.2} rx={0.4} fill="#60a5fa" stroke={colour} strokeWidth={0.5} />
              <Rect x={2.4} y={-1.6} width={4.6} height={3.2} rx={0.4} fill="#60a5fa" stroke={colour} strokeWidth={0.5} />
              <Line x1={-2.4} y1={0} x2={2.4} y2={0} stroke={colour} strokeWidth={0.6} />
              <Rect x={-1.8} y={-1.8} width={3.6} height={3.6} rx={0.6} fill={colour} />
            </G>
            <Outlined x={p[0] + (left ? -11 : 11) * fs} y={p[1] - 6 * fs} anchor={left ? 'end' : 'start'} size={(main ? 11 : 9.5) * fs} bold>
              {[s.name, colour]}
            </Outlined>
          </G>
        );
      })}
      <Outlined x={cx} y={cy + r + 24 * fs} anchor="middle" size={9.5 * fs} prefix={['◆', '#fde68a']}>
        {[` ${fixes.filter((x) => x.p).length} real satellites, live positions · orbit data CelesTrak`, '#94a3b8']}
      </Outlined>
    </G>
  );
}
