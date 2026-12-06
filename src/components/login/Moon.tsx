/**
 * The Moon with its real phase, drawn in SVG (the web console renders a procedural surface on a
 * canvas; React Native has no 2D canvas, so this draws the lit disc analytically with stylised maria).
 *
 * The lit limb faces +x while waxing and −x while waning, matching the web renderer, so the sky can
 * rotate the whole drawing to point the lit side at the Sun.
 */
import { useId } from 'react';
import Svg, { Circle, ClipPath, Defs, Ellipse, G, Path, RadialGradient, Stop } from 'react-native-svg';

/** Maria and a few craters on a unit disc (x, y, rx, ry, rotation°, opacity). */
const MARIA: [number, number, number, number, number, number][] = [
  [-0.28, -0.32, 0.3, 0.22, -20, 0.32], // Imbrium-like
  [0.12, -0.28, 0.2, 0.16, 10, 0.3], // Serenitatis
  [0.3, -0.05, 0.22, 0.17, 0, 0.3], // Tranquillitatis
  [0.52, -0.2, 0.11, 0.09, 0, 0.32], // Crisium
  [-0.52, 0.02, 0.26, 0.4, 8, 0.26], // Procellarum
  [-0.12, 0.25, 0.16, 0.12, 0, 0.22], // Nubium
  [0.38, 0.22, 0.14, 0.1, 30, 0.24], // Fecunditatis
  [0.2, 0.1, 0.1, 0.08, 0, 0.2], // Nectaris
];
const CRATERS: [number, number, number][] = [
  [-0.18, 0.62, 0.06], // Tycho-like
  [-0.32, -0.08, 0.045],
  [0.05, 0.45, 0.04],
  [0.6, 0.42, 0.035],
  [-0.62, -0.45, 0.03],
  [0.25, -0.6, 0.035],
];

export default function Moon({ size, phaseDeg, illumination }: { size: number; phaseDeg: number; illumination: number }) {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, '');
  const box = size * 1.9; // room for the glow
  const c = box / 2;
  const R = size / 2 - 0.5;
  const angle = (phaseDeg * Math.PI) / 180;
  const waxing = phaseDeg < 180;
  // terminator: an ellipse of x-radius R·|cos(angle)| — bulges toward the lit side for a crescent,
  // toward the dark side for a gibbous moon
  const k = Math.cos(angle);
  const rx = Math.max(0.01, R * Math.abs(k));
  const lit = `M${c} ${c - R} A${R} ${R} 0 0 1 ${c} ${c + R} A${rx} ${R} 0 0 ${k > 0 ? 0 : 1} ${c} ${c - R} Z`;
  const glow = 0.08 + illumination * 0.22;
  return (
    <Svg width={box} height={box} accessibilityLabel={`The Moon, ${Math.round(illumination * 100)}% illuminated`}>
      <Defs>
        <RadialGradient id={`${uid}g`} cx="50%" cy="50%" r="50%">
          <Stop offset="0" stopColor="#fff6dc" stopOpacity={glow} />
          <Stop offset="0.5" stopColor="#fff6dc" stopOpacity={glow * 0.35} />
          <Stop offset="1" stopColor="#fff6dc" stopOpacity={0} />
        </RadialGradient>
        <RadialGradient id={`${uid}s`} cx="42%" cy="40%" r="62%">
          <Stop offset="0" stopColor="#f4f1e8" />
          <Stop offset="0.75" stopColor="#d9d4c6" />
          <Stop offset="1" stopColor="#b9b3a4" />
        </RadialGradient>
        <ClipPath id={`${uid}c`}>
          <Path d={lit} />
        </ClipPath>
      </Defs>
      <Circle cx={c} cy={c} r={box / 2} fill={`url(#${uid}g)`} />
      {/* earthshine on the unlit part */}
      <Circle cx={c} cy={c} r={R} fill="#1c2230" fillOpacity={0.55} />
      <G transform={waxing ? undefined : `translate(${box} 0) scale(-1 1)`}>
        <G clipPath={`url(#${uid}c)`}>
          <Circle cx={c} cy={c} r={R} fill={`url(#${uid}s)`} />
          {/* surface is fixed to the Moon, so mirror it back when the lit side is flipped */}
          <G transform={waxing ? undefined : `translate(${box} 0) scale(-1 1)`}>
            {MARIA.map(([x, y, ex, ey, rot, o], i) => (
              <Ellipse key={i} cx={c + x * R} cy={c + y * R} rx={ex * R} ry={ey * R} fill="#6b6a66" fillOpacity={o} rotation={rot} origin={`${c + x * R}, ${c + y * R}`} />
            ))}
            {CRATERS.map(([x, y, r], i) => (
              <Circle key={i} cx={c + x * R} cy={c + y * R} r={r * R} fill="#ffffff" fillOpacity={i === 0 ? 0.35 : 0.18} stroke="#8a867c" strokeOpacity={0.35} strokeWidth={0.6} />
            ))}
          </G>
        </G>
      </G>
    </Svg>
  );
}
