/**
 * Real-sky engine for the login background (ported from the web console) — everything is computed
 * on the phone; nothing is sent anywhere.
 *
 * - Observer: approximated from the phone's time zone (IANA zone.tab coordinates), falling back to the
 *   UTC offset.
 * - Stars / constellations / Milky Way: J2000 catalogue positions → horizontal (alt/az) using local
 *   sidereal time. Precession since J2000 (~0.4°) is ignored — invisible at this scale.
 * - Sun, Moon, planets: astronomy-engine (topocentric, of-date).
 * - Projection: stereographic, centred on a viewing direction with the horizon near the bottom.
 */
import * as Astro from 'astronomy-engine';
import { TZ_COORDS } from './timezones';

export interface Observer {
  lat: number;
  lon: number;
  source: 'timezone' | 'offset';
  label: string;
}

const DISPLAY_ALIAS: Record<string, string> = { Calcutta: 'Kolkata', Saigon: 'Ho Chi Minh', Katmandu: 'Kathmandu', Rangoon: 'Yangon', Kiev: 'Kyiv', Dacca: 'Dhaka' };

/** Approximate observer from the phone's time zone; falls back to UTC offset → longitude. */
export function approximateObserver(): Observer {
  let zone: string | undefined;
  try {
    zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    /* Intl unavailable */
  }
  const c = zone ? TZ_COORDS[zone] : undefined;
  if (zone && c) {
    const city = zone.split('/').pop()!.replace(/_/g, ' ');
    return { lat: c[0], lon: c[1], source: 'timezone', label: DISPLAY_ALIAS[city] ?? city };
  }
  return { lat: 20, lon: (-new Date().getTimezoneOffset() / 60) * 15, source: 'offset', label: 'your time zone' };
}

/* ------------------------------------------------------------------ */
/*  Coordinates                                                        */
/* ------------------------------------------------------------------ */

const D2R = Math.PI / 180;

/** Local sidereal time in degrees. */
export function localSiderealDeg(date: Date, lon: number) {
  return (((Astro.SiderealTime(date) * 15 + lon) % 360) + 360) % 360;
}

/** Equatorial (deg) → horizontal: returns [altDeg, azDeg] with azimuth measured from north through east. */
export function toHorizontal(raDeg: number, decDeg: number, latDeg: number, lstDeg: number): [number, number] {
  const ha = (lstDeg - raDeg) * D2R;
  const dec = decDeg * D2R;
  const lat = latDeg * D2R;
  const sinAlt = Math.sin(dec) * Math.sin(lat) + Math.cos(dec) * Math.cos(lat) * Math.cos(ha);
  const alt = Math.asin(Math.max(-1, Math.min(1, sinAlt)));
  const az = Math.atan2(-Math.cos(dec) * Math.sin(ha), Math.sin(dec) * Math.cos(lat) - Math.cos(dec) * Math.sin(lat) * Math.cos(ha));
  return [alt / D2R, ((az / D2R) % 360 + 360) % 360];
}

/* ------------------------------------------------------------------ */
/*  Projection                                                         */
/* ------------------------------------------------------------------ */

export interface View {
  w: number;
  h: number;
  az0: number; // viewing azimuth (deg)
  alt0: number; // altitude at screen centre (deg)
  scale: number;
  cx: number;
  cy: number;
}

/**
 * Fit a view like a person looking up at the sky: the screen centre is ALT0 above the horizon and the
 * zoom is chosen so the horizon sits at the bottom edge. The horizontal field of view follows from the
 * aspect ratio (~100° on a 16:10 laptop screen).
 */
const ALT0 = 38;
export function makeView(w: number, h: number, lat: number, visibleWidth = w, facingAz?: number, centreAlt = ALT0, zoom = 1, horizonFrac = 0.97): View {
  const az0 = facingAz ?? (lat >= 0 ? 180 : 0);
  // centre on the part of the screen not covered by side panels (e.g. the login form)
  const cx = visibleWidth / 2;
  const horizonY = h * horizonFrac;
  const cyBase = horizonY * 0.464;
  const scale = ((horizonY - cyBase) / (2 * Math.tan((ALT0 / 2) * D2R))) * zoom;
  // keep the horizon at the bottom when zoomed out; when tilted up it may drop below the screen
  const cy = Math.max(cyBase, horizonY - scale * 2 * Math.tan((centreAlt / 2) * D2R));
  return { w, h, az0, alt0: centreAlt, scale, cx, cy };
}

/**
 * Stereographic projection of (alt, az). Returns [x, y, depth] where depth > -1 is the cosine of the
 * angle from the view centre (used to drop points far behind the viewer).
 */
export function project(v: View, altDeg: number, azDeg: number): [number, number, number] {
  const alt = altDeg * D2R;
  const daz = (azDeg - v.az0) * D2R;
  const x = Math.cos(alt) * Math.sin(daz);
  const y = Math.cos(alt) * Math.cos(daz);
  const z = Math.sin(alt);
  const a0 = v.alt0 * D2R;
  const yf = y * Math.cos(a0) + z * Math.sin(a0); // forward
  const zu = -y * Math.sin(a0) + z * Math.cos(a0); // up
  const k = 2 / (1 + Math.max(yf, -0.98));
  return [v.cx + k * x * v.scale, v.cy - k * zu * v.scale, yf];
}

/* ------------------------------------------------------------------ */
/*  Solar-system bodies                                                 */
/* ------------------------------------------------------------------ */

export interface Body {
  name: string;
  alt: number;
  az: number;
  mag: number;
  color: string;
}

const PLANETS: [Astro.Body, string][] = [
  [Astro.Body.Mercury, '#e7dcc8'],
  [Astro.Body.Venus, '#fffbe6'],
  [Astro.Body.Mars, '#ff9a6b'],
  [Astro.Body.Jupiter, '#f5e3c0'],
  [Astro.Body.Saturn, '#f2d48f'],
];

export interface SkyBodies {
  planets: Body[];
  sun: { alt: number; az: number; rise?: Date; set?: Date };
  moon: { alt: number; az: number; phaseDeg: number; illumination: number; name: string; rise?: Date; set?: Date };
}

export function moonPhaseName(deg: number) {
  const names = ['New Moon', 'Waxing Crescent', 'First Quarter', 'Waxing Gibbous', 'Full Moon', 'Waning Gibbous', 'Last Quarter', 'Waning Crescent'];
  return names[Math.round(deg / 45) % 8];
}

export function computeBodies(date: Date, o: Observer): SkyBodies {
  const obs = new Astro.Observer(o.lat, o.lon, 0);
  const horiz = (b: Astro.Body) => {
    const eq = Astro.Equator(b, date, obs, true, true);
    const h = Astro.Horizon(date, obs, eq.ra, eq.dec, 'normal');
    return { alt: h.altitude, az: h.azimuth };
  };
  const planets = PLANETS.map(([b, color]) => ({ name: b, ...horiz(b), mag: Astro.Illumination(b, date).mag, color }));
  const phaseDeg = Astro.MoonPhase(date);
  const moon = horiz(Astro.Body.Moon);
  const rise = Astro.SearchRiseSet(Astro.Body.Moon, obs, +1, date, 1.2)?.date;
  const set = Astro.SearchRiseSet(Astro.Body.Moon, obs, -1, date, 1.2)?.date;
  return {
    planets,
    sun: {
      ...horiz(Astro.Body.Sun),
      rise: Astro.SearchRiseSet(Astro.Body.Sun, obs, +1, date, 1.2)?.date,
      set: Astro.SearchRiseSet(Astro.Body.Sun, obs, -1, date, 1.2)?.date,
    },
    moon: { ...moon, phaseDeg, illumination: Astro.Illumination(Astro.Body.Moon, date).phase_fraction, name: moonPhaseName(phaseDeg), rise, set },
  };
}

const COMPASS_16 = ['north', 'north-northeast', 'northeast', 'east-northeast', 'east', 'east-southeast', 'southeast', 'south-southeast', 'south', 'south-southwest', 'southwest', 'west-southwest', 'west', 'west-northwest', 'northwest', 'north-northwest'];
export function compassName(az: number) {
  return COMPASS_16[Math.round((((az % 360) + 360) % 360) / 22.5) % 16];
}

/**
 * Viewing direction. Priority: the Sun while it is up or colouring the sky (day / bright twilight),
 * then the Moon, otherwise the celestial equator (south in the northern hemisphere). The target is
 * offset 28° so it sits right of centre, clear of the headline. If both Sun and Moon are up and close
 * together, the view is centred between them. When the target is high, the view tilts up to keep it
 * on screen.
 */
export function chooseFacing(bodies: SkyBodies | null, lat: number): { az: number; alt0: number; zoom: number } {
  const norm = (a: number) => ((a % 360) + 360) % 360;
  const fallback = { az: lat >= 0 ? 180 : 0, alt0: ALT0, zoom: 1 };
  if (!bodies) return fallback;
  const { sun, moon } = bodies;
  let targetAz: number | null = null;
  let targetAlt = 0;
  if (sun.alt > -8) {
    targetAz = sun.az;
    targetAlt = sun.alt;
    if (moon.alt > 2) {
      const d = ((moon.az - sun.az + 540) % 360) - 180; // signed azimuth difference
      // Frame both together; zoom out (wider field) when they are far apart. The default field is
      // ~75° wide near the horizon, so beyond ~60° apart the view widens.
      if (Math.abs(d) < 160) {
        const mid = sun.az + d / 2;
        const zoom = Math.max(0.45, Math.min(1, 60 / Math.max(1, Math.abs(d))));
        return { az: norm(mid), alt0: Math.max(ALT0, Math.min(62, Math.max(sun.alt, moon.alt) - 14)), zoom };
      }
    }
  } else if (moon.alt > 2) {
    targetAz = moon.az;
    targetAlt = moon.alt;
  }
  if (targetAz === null) return fallback;
  return { az: norm(targetAz - 28), alt0: Math.max(ALT0, Math.min(62, targetAlt - 14)), zoom: 1 };
}

/* ------------------------------------------------------------------ */
/*  Sky brightness / colour from the Sun's altitude                     */
/* ------------------------------------------------------------------ */

export type SkyPhase = 'day' | 'golden' | 'civil' | 'nautical' | 'astronomical' | 'night';

export function skyPhase(sunAlt: number): SkyPhase {
  if (sunAlt >= 6) return 'day';
  if (sunAlt >= -0.83) return 'golden';
  if (sunAlt >= -6) return 'civil';
  if (sunAlt >= -12) return 'nautical';
  if (sunAlt >= -18) return 'astronomical';
  return 'night';
}

type RGB = [number, number, number];
// [sunAlt, zenith, horizon, sun-side glow colour, glow strength]
const SKY_KEYS: [number, RGB, RGB, RGB, number][] = [
  [-18, [5, 10, 20], [6, 12, 24], [60, 60, 140], 0],
  [-12, [6, 12, 30], [14, 22, 48], [80, 70, 150], 0.18],
  [-8, [10, 22, 52], [32, 36, 76], [190, 90, 100], 0.35],
  [-4, [20, 38, 84], [70, 60, 100], [245, 120, 60], 0.6],
  [0, [32, 62, 120], [120, 110, 140], [255, 150, 70], 0.75],
  [4, [34, 72, 136], [128, 128, 150], [255, 185, 110], 0.55],
  [10, [28, 76, 148], [96, 138, 188], [255, 228, 180], 0.32],
  [30, [22, 72, 146], [88, 136, 190], [255, 248, 225], 0.22],
];

function lerp(a: number, b: number, t: number) {
  return a + (b - a) * t;
}
function lerpRGB(a: RGB, b: RGB, t: number): RGB {
  return [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
}

export interface SkyLook {
  zenith: string;
  horizon: string;
  glow: string; // "r,g,b"
  glowStrength: number;
  /** 0 = full night, 1 = full daylight — opacity of the painted sky. */
  daylight: number;
  /** Faintest star magnitude visible at this sky brightness. */
  limitingMag: number;
}

export function skyLook(sunAlt: number): SkyLook {
  const k = SKY_KEYS;
  let i = 0;
  while (i < k.length - 2 && sunAlt > k[i + 1][0]) i++;
  const t = Math.max(0, Math.min(1, (sunAlt - k[i][0]) / (k[i + 1][0] - k[i][0])));
  const z = lerpRGB(k[i][1], k[i + 1][1], t);
  const hz = lerpRGB(k[i][2], k[i + 1][2], t);
  const g = lerpRGB(k[i][3], k[i + 1][3], t);
  const rgb = (c: RGB) => `rgb(${c.map(Math.round).join(',')})`;
  // limiting magnitude: ~5.5 in a dark sky, ~2 at the end of civil twilight, none in daylight
  const LM: [number, number][] = [[-18, 5.5], [-12, 4.2], [-9, 3.2], [-6, 2], [-3, 0.6], [0, -0.8], [6, -3], [15, -4.2]];
  let j = 0;
  while (j < LM.length - 2 && sunAlt > LM[j + 1][0]) j++;
  const u = Math.max(0, Math.min(1, (sunAlt - LM[j][0]) / (LM[j + 1][0] - LM[j][0])));
  return {
    zenith: rgb(z),
    horizon: rgb(hz),
    glow: g.map(Math.round).join(','),
    glowStrength: lerp(k[i][4], k[i + 1][4], t),
    daylight: Math.max(0, Math.min(1, (sunAlt + 18) / 16)),
    limitingMag: lerp(LM[j][1], LM[j + 1][1], u),
  };
}

/** Star colour from the B−V index (blue-white → white → yellow → orange → red). */
export function starColor(bv: number) {
  if (bv < 0) return '170,200,255';
  if (bv < 0.3) return '220,232,255';
  if (bv < 0.6) return '255,250,240';
  if (bv < 1.0) return '255,236,200';
  if (bv < 1.5) return '255,210,160';
  return '255,180,130';
}
