import { Platform } from 'react-native';

/** Dark "ink" palette carried over from the web console's Tailwind config. */
export const C = {
  bg: '#050a14', // ink-950
  surface: '#0a1120', // ink-900
  surface2: '#0d1628', // ink-850
  raised: '#111c31', // ink-800
  border: 'rgba(255,255,255,0.07)',
  borderStrong: 'rgba(255,255,255,0.12)',
  fill: 'rgba(255,255,255,0.03)',

  text: '#f1f5f9', // slate-100
  textStrong: '#ffffff',
  textDim: '#cbd5e1', // slate-300
  muted: '#94a3b8', // slate-400
  faint: '#64748b', // slate-500

  brand: '#2dd4bf', // brand-400
  brandStrong: '#14b8a6', // brand-500
  brandSoft: '#5eead4', // brand-300
  accent: '#e9c46a',
  accentSoft: '#f2d58c',

  good: '#34d399',
  goodSoft: '#6ee7b7',
  warn: '#fbbf24',
  warnSoft: '#fcd34d',
  bad: '#fb7185',
  badSoft: '#fda4af',
  info: '#2dd4bf',
} as const;

export const MONO = Platform.select({ ios: 'Menlo', android: 'monospace', default: 'monospace' });

export type Tone = 'good' | 'warn' | 'bad' | 'muted' | 'info';

export const TONE: Record<Tone, { fg: string; bg: string; border: string; dot: string }> = {
  good: { fg: C.goodSoft, bg: 'rgba(16,185,129,0.12)', border: 'rgba(16,185,129,0.3)', dot: C.good },
  warn: { fg: C.warnSoft, bg: 'rgba(245,158,11,0.12)', border: 'rgba(245,158,11,0.3)', dot: C.warn },
  bad: { fg: C.badSoft, bg: 'rgba(244,63,94,0.12)', border: 'rgba(244,63,94,0.3)', dot: C.bad },
  info: { fg: C.brandSoft, bg: 'rgba(20,184,166,0.12)', border: 'rgba(20,184,166,0.3)', dot: C.brand },
  muted: { fg: C.muted, bg: 'rgba(255,255,255,0.04)', border: 'rgba(255,255,255,0.1)', dot: C.faint },
};
