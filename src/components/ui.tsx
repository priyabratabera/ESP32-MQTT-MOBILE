import * as Clipboard from 'expo-clipboard';
import { Check, CircleAlert, Copy, Info, OctagonAlert, TriangleAlert, WifiOff, CircleCheck } from 'lucide-react-native';
import { useEffect, useState, type ComponentType, type ReactNode } from 'react';
import {
  ActivityIndicator, Animated, Pressable, StyleSheet, Text, View, type StyleProp, type TextStyle, type ViewStyle,
} from 'react-native';
import { signalBars } from '@/lib/format';
import { C, MONO, TONE, type Tone } from '@/lib/theme';
import type { DeviceStatus, Severity } from '@/lib/types';

export type IconType = ComponentType<{ size?: number; color?: string; strokeWidth?: number }>;

/* ------------------------------ Layout ------------------------------ */

export function Card({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  return <View style={[s.card, style]}>{children}</View>;
}

export function CardHeader({ title, subtitle, icon: Icon, iconColor = C.brandSoft, right }: { title: string; subtitle?: string; icon?: IconType; iconColor?: string; right?: ReactNode }) {
  return (
    <View style={s.cardHeader}>
      <View style={{ flex: 1, minWidth: 0 }}>
        <View style={s.row}>
          {Icon && <Icon size={16} color={iconColor} />}
          <Text style={s.cardTitle}>{title}</Text>
        </View>
        {subtitle ? <Text style={s.cardSubtitle}>{subtitle}</Text> : null}
      </View>
      {right}
    </View>
  );
}

export function SectionTitle({ title, subtitle, right }: { title: string; subtitle?: string; right?: ReactNode }) {
  return (
    <View style={[s.row, { justifyContent: 'space-between', alignItems: 'flex-end', marginBottom: 4 }]}>
      <View style={{ flex: 1 }}>
        <Text style={s.h1}>{title}</Text>
        {subtitle ? <Text style={s.sub}>{subtitle}</Text> : null}
      </View>
      {right}
    </View>
  );
}

export function KV({ k, v, mono, last }: { k: string; v: ReactNode; mono?: boolean; last?: boolean }) {
  return (
    <View style={[s.kv, !last && s.divider]}>
      <Text style={s.kvKey}>{k}</Text>
      {typeof v === 'string' || typeof v === 'number' ? (
        <Text style={[s.kvVal, mono && { fontFamily: MONO, fontSize: 13 }]} numberOfLines={1}>{v}</Text>
      ) : (
        v
      )}
    </View>
  );
}

export function Label({ children, style }: { children: ReactNode; style?: StyleProp<TextStyle> }) {
  return <Text style={[s.label, style]}>{children}</Text>;
}

/* ------------------------------ Status ------------------------------ */

function usePulse(active: boolean) {
  const [v] = useState(() => new Animated.Value(0));
  useEffect(() => {
    if (!active) {
      v.stopAnimation();
      v.setValue(0);
      return;
    }
    const loop = Animated.loop(Animated.timing(v, { toValue: 1, duration: 1400, useNativeDriver: true }));
    loop.start();
    return () => loop.stop();
  }, [active, v]);
  return v;
}

export function Dot({ tone, pulse, size = 6 }: { tone: Tone; pulse?: boolean; size?: number }) {
  const p = usePulse(!!pulse);
  const color = TONE[tone].dot;
  return (
    <View style={{ width: size, height: size }}>
      {pulse && (
        <Animated.View
          style={{
            position: 'absolute', width: size, height: size, borderRadius: size, backgroundColor: color,
            opacity: p.interpolate({ inputRange: [0, 1], outputRange: [0.6, 0] }),
            transform: [{ scale: p.interpolate({ inputRange: [0, 1], outputRange: [1, 2.6] }) }],
          }}
        />
      )}
      <View style={{ width: size, height: size, borderRadius: size, backgroundColor: color }} />
    </View>
  );
}

export function Pill({ tone, children, pulse, icon: Icon }: { tone: Tone; children: ReactNode; pulse?: boolean; icon?: IconType }) {
  const t = TONE[tone];
  return (
    <View style={[s.pill, { backgroundColor: t.bg, borderColor: t.border }]}>
      {Icon ? <Icon size={12} color={t.fg} /> : <Dot tone={tone} pulse={pulse} />}
      <Text style={[s.pillText, { color: t.fg }]} numberOfLines={1}>{children}</Text>
    </View>
  );
}

export function StatusBadge({ status }: { status: DeviceStatus }) {
  const cfg = {
    online: { label: 'Online', tone: 'good' as Tone, Icon: CircleCheck },
    warning: { label: 'Warning', tone: 'warn' as Tone, Icon: TriangleAlert },
    offline: { label: 'Offline', tone: 'muted' as Tone, Icon: WifiOff },
  }[status];
  return <Pill tone={cfg.tone} icon={cfg.Icon}>{cfg.label}</Pill>;
}

export function SeverityBadge({ severity }: { severity: Severity }) {
  const cfg = {
    critical: { label: 'Critical', tone: 'bad' as Tone, Icon: OctagonAlert },
    warning: { label: 'Warning', tone: 'warn' as Tone, Icon: TriangleAlert },
    info: { label: 'Info', tone: 'info' as Tone, Icon: Info },
  }[severity];
  return <Pill tone={cfg.tone} icon={cfg.Icon}>{cfg.label}</Pill>;
}

export function Bars({ count, color }: { count: number; color: string }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'flex-end', height: 14, gap: 2 }}>
      {[1, 2, 3, 4].map((i) => (
        <View key={i} style={{ width: 3, height: `${i * 25}%`, borderRadius: 1, backgroundColor: i <= count ? color : 'rgba(255,255,255,0.1)' }} />
      ))}
    </View>
  );
}

export function SignalBars({ rssi, showValue = true }: { rssi: number | null; showValue?: boolean }) {
  const bars = signalBars(rssi);
  const color = bars >= 3 ? C.good : bars === 2 ? C.warn : C.bad;
  return (
    <View style={s.row}>
      <Bars count={bars} color={color} />
      {showValue && <Text style={s.monoSmall}>{rssi ?? '—'} dBm</Text>}
    </View>
  );
}

export function Battery({ level }: { level: number | null | undefined }) {
  if (level === null || level === undefined) return <Text style={s.monoSmall}>Mains</Text>;
  const color = level > 50 ? C.good : level > 20 ? C.warn : C.bad;
  return (
    <View style={s.row}>
      <View style={{ width: 24, height: 12, borderRadius: 3, borderWidth: 1, borderColor: 'rgba(255,255,255,0.25)', padding: 1.5 }}>
        <View style={{ height: '100%', width: `${Math.max(6, level)}%`, borderRadius: 1.5, backgroundColor: color }} />
      </View>
      <Text style={s.monoSmall}>{Math.round(level)}%</Text>
    </View>
  );
}

/* ------------------------------ Controls ------------------------------ */

export function Segmented<T extends string>({ value, options, onChange, scroll }: { value: T; options: readonly T[] | readonly { value: T; label: string }[]; onChange: (v: T) => void; scroll?: boolean }) {
  return (
    <View style={[s.seg, scroll && { alignSelf: 'flex-start' }]}>
      {options.map((o) => {
        const v = (typeof o === 'string' ? o : o.value) as T;
        const l = typeof o === 'string' ? o : o.label;
        const active = v === value;
        return (
          <Pressable key={v} onPress={() => onChange(v)} style={[s.segBtn, active && s.segBtnActive]} accessibilityRole="radio" accessibilityState={{ checked: active }}>
            <Text style={[s.segText, active && s.segTextActive]} numberOfLines={1}>{l}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

export function Button({
  title, onPress, variant = 'primary', icon: Icon, loading, disabled, small, style, color,
}: {
  title: string; onPress?: () => void; variant?: 'primary' | 'ghost' | 'danger'; icon?: IconType; loading?: boolean; disabled?: boolean; small?: boolean;
  style?: StyleProp<ViewStyle>; color?: string;
}) {
  const fg = color ?? (variant === 'primary' ? C.bg : variant === 'danger' ? '#fff' : C.textDim);
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled || loading}
      style={({ pressed }) => [
        s.btn,
        small && s.btnSmall,
        variant === 'primary' && { backgroundColor: C.brand },
        variant === 'ghost' && { backgroundColor: 'rgba(255,255,255,0.04)', borderColor: C.border, borderWidth: 1 },
        variant === 'danger' && { backgroundColor: '#f43f5e' },
        (disabled || loading) && { opacity: 0.5 },
        pressed && { opacity: 0.8 },
        style,
      ]}
      accessibilityRole="button"
    >
      {loading ? <ActivityIndicator size="small" color={fg} /> : Icon ? <Icon size={small ? 14 : 16} color={fg} /> : null}
      <Text style={[s.btnText, small && { fontSize: 12 }, { color: fg }]}>{title}</Text>
    </Pressable>
  );
}

export function Switch({ on, onChange, disabled, pending, label }: { on: boolean; onChange: (v: boolean) => void; disabled?: boolean; pending?: boolean; label: string }) {
  return (
    <Pressable
      onPress={() => onChange(!on)}
      disabled={disabled || pending}
      accessibilityRole="switch"
      accessibilityLabel={label}
      accessibilityState={{ checked: on, disabled: disabled || pending }}
      hitSlop={8}
      style={[s.switch, on ? s.switchOn : s.switchOff, (disabled || pending) && { opacity: 0.5 }]}
    >
      <View style={[s.knob, { left: on ? 23 : 3 }]}>{pending && <ActivityIndicator size="small" color={C.surface} style={{ transform: [{ scale: 0.6 }] }} />}</View>
    </Pressable>
  );
}

export function CopyText({ value }: { value?: string }) {
  const [done, setDone] = useState(false);
  if (!value) return <Text style={s.kvVal}>—</Text>;
  return (
    <Pressable
      style={s.row}
      onPress={async () => {
        await Clipboard.setStringAsync(value);
        setDone(true);
        setTimeout(() => setDone(false), 1400);
      }}
      accessibilityLabel={`Copy ${value}`}
    >
      <Text style={[s.kvVal, { fontFamily: MONO, fontSize: 13 }]}>{value}</Text>
      {done ? <Check size={14} color={C.good} /> : <Copy size={14} color={C.faint} />}
    </Pressable>
  );
}

/* ------------------------------ Feedback ------------------------------ */

export function Skeleton({ height = 16, style }: { height?: number; style?: StyleProp<ViewStyle> }) {
  const p = usePulse(true);
  return <Animated.View style={[{ height, borderRadius: 8, backgroundColor: 'rgba(255,255,255,0.05)', opacity: p.interpolate({ inputRange: [0, 0.5, 1], outputRange: [0.5, 1, 0.5] }) }, style]} />;
}

export function EmptyState({ title, text, icon: Icon = Info }: { title: string; text?: string; icon?: IconType }) {
  return (
    <View style={{ alignItems: 'center', paddingHorizontal: 24, paddingVertical: 36 }}>
      <View style={{ borderRadius: 999, borderWidth: 1, borderColor: C.border, backgroundColor: C.fill, padding: 12 }}>
        <Icon size={20} color={C.muted} />
      </View>
      <Text style={{ marginTop: 12, fontSize: 14, fontWeight: '500', color: C.text }}>{title}</Text>
      {text ? <Text style={{ marginTop: 4, maxWidth: 280, textAlign: 'center', fontSize: 12, color: C.faint }}>{text}</Text> : null}
    </View>
  );
}

export function ErrorBanner({ error, onRetry }: { error?: Error | null; onRetry?: () => void }) {
  if (!error) return null;
  return (
    <View style={[s.banner, { borderColor: TONE.bad.border, backgroundColor: TONE.bad.bg }]}>
      <CircleAlert size={16} color={C.badSoft} />
      <Text style={{ flex: 1, color: '#fecdd3', fontSize: 13 }}>{error.message}</Text>
      {onRetry && <Button title="Retry" variant="ghost" small onPress={onRetry} />}
    </View>
  );
}

export function Banner({ tone, children, icon: Icon = TriangleAlert }: { tone: Tone; children: ReactNode; icon?: IconType }) {
  const t = TONE[tone];
  return (
    <View style={[s.banner, { borderColor: t.border, backgroundColor: t.bg, alignItems: 'flex-start' }]}>
      <Icon size={15} color={t.fg} />
      <View style={{ flex: 1 }}>{typeof children === 'string' ? <Text style={{ color: t.fg, fontSize: 12 }}>{children}</Text> : children}</View>
    </View>
  );
}

/* ------------------------------ Styles ------------------------------ */

export const s = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  card: { backgroundColor: C.surface, borderRadius: 16, borderWidth: 1, borderColor: C.border, overflow: 'hidden' },
  cardHeader: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 14, borderBottomWidth: 1, borderBottomColor: C.border },
  cardTitle: { fontSize: 14, fontWeight: '600', color: C.text },
  cardSubtitle: { marginTop: 2, fontSize: 12, color: C.faint },
  h1: { fontSize: 22, fontWeight: '600', color: C.textStrong, letterSpacing: -0.3 },
  sub: { marginTop: 4, fontSize: 13, color: C.muted },
  label: { fontSize: 10.5, textTransform: 'uppercase', letterSpacing: 0.8, color: C.faint },
  kv: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 16, paddingHorizontal: 16, paddingVertical: 12 },
  kvKey: { fontSize: 13, color: C.muted },
  kvVal: { fontSize: 14, color: C.text, flexShrink: 1, textAlign: 'right' },
  divider: { borderBottomWidth: 1, borderBottomColor: 'rgba(255,255,255,0.05)' },
  monoSmall: { fontFamily: MONO, fontSize: 12, color: C.muted },
  pill: { flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start', borderWidth: 1, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 3 },
  pillText: { fontSize: 11.5, fontWeight: '500' },
  seg: { flexDirection: 'row', backgroundColor: 'rgba(255,255,255,0.04)', borderRadius: 10, borderWidth: 1, borderColor: C.border, padding: 3 },
  segBtn: { flexGrow: 1, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 7, alignItems: 'center' },
  segBtnActive: { backgroundColor: 'rgba(255,255,255,0.1)' },
  segText: { fontSize: 12.5, color: C.muted, fontWeight: '500' },
  segTextActive: { color: C.textStrong },
  btn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, borderRadius: 10, paddingHorizontal: 16, paddingVertical: 11 },
  btnSmall: { paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8, gap: 6 },
  btnText: { fontSize: 14, fontWeight: '600' },
  switch: { width: 48, height: 28, borderRadius: 999, borderWidth: 1, justifyContent: 'center' },
  switchOn: { backgroundColor: 'rgba(20,184,166,0.85)', borderColor: 'rgba(45,212,191,0.5)' },
  switchOff: { backgroundColor: 'rgba(255,255,255,0.06)', borderColor: 'rgba(255,255,255,0.1)' },
  knob: { position: 'absolute', width: 20, height: 20, borderRadius: 10, backgroundColor: '#fff', alignItems: 'center', justifyContent: 'center' },
  banner: { flexDirection: 'row', alignItems: 'center', gap: 10, borderRadius: 12, borderWidth: 1, paddingHorizontal: 14, paddingVertical: 11 },
  input: {
    backgroundColor: 'rgba(5,10,20,0.6)', borderWidth: 1, borderColor: C.borderStrong, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 11,
    fontSize: 15, color: C.text,
  },
});
