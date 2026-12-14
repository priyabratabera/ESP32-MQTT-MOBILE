/**
 * Orbital elements (TLE) for a few well-known satellites, from CelesTrak — the same catalogue the
 * web console's /api/satellites route serves. The web app needs that proxy because CelesTrak sends
 * no CORS headers; the phone fetches directly. CelesTrak asks clients not to re-download more often
 * than every couple of hours, so results are cached on the phone for 6 h.
 * Nothing about the user is sent — only the fixed catalogue numbers below.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';

export interface Tle { id: number; name: string; line1: string; line2: string }

const CATALOG: { id: number; name: string }[] = [
  { id: 25544, name: 'ISS' },
  { id: 48274, name: 'Tiangong' },
  { id: 20580, name: 'Hubble' },
  { id: 49260, name: 'Landsat 9' },
  { id: 25994, name: 'Terra' },
  { id: 27424, name: 'Aqua' },
  { id: 33591, name: 'NOAA 19' },
  { id: 43013, name: 'NOAA 20' },
];

const CACHE_KEY = 'so.satellites';
const TTL_MS = 6 * 3600_000;
const RETRY_MS = 10 * 60_000;

let memory: { at: number; tles: Tle[] } | null = null;
let lastFailure = 0;
let inflight: Promise<Tle[]> | null = null;

async function fetchOne(sat: { id: number; name: string }): Promise<Tle | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15_000);
  try {
    const res = await fetch(`https://celestrak.org/NORAD/elements/gp.php?CATNR=${sat.id}&FORMAT=TLE`, {
      headers: { 'User-Agent': 'SensorOps mobile (login globe)' },
      signal: ctrl.signal,
    });
    if (!res.ok) return null;
    const lines = (await res.text()).split(/\r?\n/).map((l) => l.trimEnd()).filter(Boolean);
    const line1 = lines.find((l) => l.startsWith('1 '));
    const line2 = lines.find((l) => l.startsWith('2 '));
    return line1 && line2 ? { id: sat.id, name: sat.name, line1, line2 } : null;
  } finally {
    clearTimeout(timer);
  }
}

async function refresh(): Promise<Tle[]> {
  const got = await Promise.all(CATALOG.map((s) => fetchOne(s).catch(() => null)));
  const tles = got.filter((t): t is Tle => !!t);
  if (!tles.length) throw new Error('CelesTrak returned no elements');
  memory = { at: Date.now(), tles };
  AsyncStorage.setItem(CACHE_KEY, JSON.stringify(memory)).catch(() => {});
  return tles;
}

/** Cached elements (≤ 6 h old) or a fresh download; stale elements are still used if the download fails. */
export async function loadSatellites(): Promise<Tle[]> {
  if (!memory) {
    try {
      const saved = await AsyncStorage.getItem(CACHE_KEY);
      if (saved) memory = JSON.parse(saved);
    } catch {
      /* ignore */
    }
  }
  const now = Date.now();
  if ((!memory || now - memory.at >= TTL_MS) && now - lastFailure > RETRY_MS) {
    inflight ??= refresh().finally(() => (inflight = null));
    try {
      await inflight;
    } catch {
      lastFailure = now;
    }
  }
  if (!memory?.tles.length) throw new Error('Satellite data is unavailable right now');
  return memory.tles;
}
