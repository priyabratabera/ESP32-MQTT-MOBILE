/** Validated categorical slots (dark mode, surface #0a1120) — fixed order, never cycled. */
export const SERIES = {
  blue: '#338ced',
  orange: '#e76624',
  aqua: '#00a888',
  violet: '#9887ef',
} as const;

/** Reserved status colors — always paired with an icon + label. */
export const STATUS = {
  good: '#0aac23',
  warning: '#fbb315',
  serious: '#f18a59',
  critical: '#dc3c3d',
  neutral: '#64748b',
} as const;

export const AXIS = { grid: 'rgba(148,163,184,0.08)', tick: '#64748b' };
