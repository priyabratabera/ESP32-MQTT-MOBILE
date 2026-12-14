/**
 * Remote restart (ported from the web console): sends RESTART to the device (admin only, confirmed
 * first), then follows the reboot from the live feed — confirmation, the board going quiet, and its
 * first message back.
 */
import { CircleCheck, CircleX, RotateCcw } from 'lucide-react-native';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, Text, View } from 'react-native';
import { api } from '@/lib/api';
import type { DeviceState } from '@/lib/device-feed';
import { C } from '@/lib/theme';

/** Heartbeats arrive every ~2 s, so this much silence after the command means the board went down. */
const QUIET_MS = 6_000;
/** No confirmation and no silence by then: the firmware most likely does not handle RESTART. */
const NO_SIGN_MS = 30_000;
/** Down for longer than this: something is wrong (power, Wi-Fi, boot loop). */
const NOT_BACK_MS = 120_000;

type Phase =
  | { kind: 'idle' }
  | { kind: 'sending' }
  | { kind: 'sent'; at: number }
  | { kind: 'down'; at: number; downAt: number }
  | { kind: 'back'; at: number; backAt: number }
  | { kind: 'no-sign'; at: number }
  | { kind: 'not-back'; at: number; downAt: number }
  | { kind: 'error'; message: string };

const hms = (t: number) => new Date(t).toLocaleTimeString([], { hour12: false });
const lastHeard = (d?: DeviceState) => Math.max(d?.telemetryAt ?? 0, d?.statusAt ?? 0);

const AMBER = { fg: '#fde68a', border: 'rgba(251,191,36,0.3)', bg: 'rgba(251,191,36,0.06)' };

export default function RestartControl({
  device, hardwareId, online, isAdmin, compact = false,
}: {
  device?: DeviceState;
  hardwareId?: string;
  /** Device is reporting right now (a restart command to an offline board would go nowhere). */
  online: boolean;
  isAdmin: boolean;
  /** Inline (button and status side by side) for the Classic strip. */
  compact?: boolean;
}) {
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const [now, setNow] = useState(() => Date.now());

  const tracking = phase.kind === 'sent' || phase.kind === 'down';
  useEffect(() => {
    if (!tracking) return;
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, [tracking]);

  // follow the reboot from what the live feed hears
  const heard = lastHeard(device);
  const restartAckAt = device?.restartAckAt ?? 0;
  useEffect(() => {
    let next: Phase | null = null;
    if (phase.kind === 'sent') {
      const acked = restartAckAt >= phase.at;
      const quietFor = now - Math.max(heard, phase.at);
      if (quietFor >= QUIET_MS) next = { kind: 'down', at: phase.at, downAt: Math.max(heard, phase.at) };
      else if (!acked && now - phase.at >= NO_SIGN_MS) next = { kind: 'no-sign', at: phase.at };
    } else if (phase.kind === 'down') {
      if (heard > phase.downAt + 1000) next = { kind: 'back', at: phase.at, backAt: heard };
      else if (now - phase.downAt >= NOT_BACK_MS) next = { kind: 'not-back', at: phase.at, downAt: phase.downAt };
    } else if (phase.kind === 'not-back' && heard > phase.downAt + 1000) {
      // a device that comes back after we gave up still counts as back
      next = { kind: 'back', at: phase.at, backAt: heard };
    }
    if (!next) return;
    const p = next;
    const t = setTimeout(() => setPhase(p), 0);
    return () => clearTimeout(t);
  }, [now, heard, restartAckAt, phase]);

  const send = async () => {
    if (!hardwareId) return;
    setPhase({ kind: 'sending' });
    try {
      await api(`devices/${encodeURIComponent(hardwareId)}/restart`, { method: 'POST' });
      const at = Date.now();
      setNow(at);
      setPhase({ kind: 'sent', at });
    } catch (e) {
      setPhase({ kind: 'error', message: (e as Error).message });
    }
  };

  const confirm = () =>
    Alert.alert(
      `Restart ${hardwareId}?`,
      'The board reboots immediately. It stops sending readings for a few seconds while it starts up and reconnects to Wi-Fi and the broker.\n\nAny variables set from the device console are lost.',
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Restart now', style: 'destructive', onPress: send },
      ],
    );

  const busy = phase.kind === 'sending' || tracking;
  const disabledReason = !isAdmin ? 'Only administrators can restart devices' : !hardwareId ? 'No device selected' : !online ? 'The device is offline — it cannot receive a restart' : null;
  const acked = 'at' in phase && restartAckAt >= phase.at;

  const status = (() => {
    switch (phase.kind) {
      case 'sending':
        return { tone: 'busy', text: 'Sending restart…' };
      case 'sent':
        return { tone: 'busy', text: acked ? 'Device confirmed · rebooting…' : `Sent ${hms(phase.at)} · waiting for the device…` };
      case 'down':
        return { tone: 'busy', text: `Rebooting · offline ${Math.max(0, Math.round((now - phase.downAt) / 1000))} s…` };
      case 'back':
        return { tone: 'good', text: `Back online at ${hms(phase.backAt)} · took ${Math.round((phase.backAt - phase.at) / 1000)} s` };
      case 'no-sign':
        return { tone: 'warn', text: 'No sign of a restart after 30 s. Check that the firmware is running and subscribed to its …/commands topic.' };
      case 'not-back':
        return { tone: 'bad', text: `Not back after ${Math.round(NOT_BACK_MS / 60000)} min — check the board's power and Wi-Fi.` };
      case 'error':
        return { tone: 'bad', text: phase.message };
      default:
        return null;
    }
  })();
  const statusColor = status?.tone === 'good' ? C.goodSoft : status?.tone === 'warn' ? C.warnSoft : status?.tone === 'bad' ? C.badSoft : C.textDim;
  const disabled = !!disabledReason || busy;

  return (
    <View style={compact ? { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' } : { alignItems: 'center', gap: 6 }}>
      <Pressable
        onPress={confirm}
        disabled={disabled}
        accessibilityRole="button"
        accessibilityLabel="Restart device"
        accessibilityHint={disabledReason ?? 'Asks for confirmation, then reboots the ESP32'}
        accessibilityState={{ disabled, busy }}
        hitSlop={6}
        style={({ pressed }) => ({
          flexDirection: 'row', alignItems: 'center', gap: 6, borderRadius: 8, borderWidth: 1, borderColor: AMBER.border, backgroundColor: AMBER.bg,
          paddingHorizontal: compact ? 10 : 12, paddingVertical: compact ? 5 : 7, opacity: disabled ? 0.45 : pressed ? 0.75 : 1,
        })}
      >
        {busy ? <ActivityIndicator size="small" color={AMBER.fg} /> : <RotateCcw size={14} color={AMBER.fg} />}
        <Text style={{ fontSize: compact ? 12 : 13, fontWeight: '500', color: AMBER.fg }}>{busy ? 'Restarting…' : 'Restart device'}</Text>
      </Pressable>
      {status ? (
        <View accessibilityLiveRegion="polite" style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 4, maxWidth: compact ? 260 : 190 }}>
          {status.tone === 'good' && <CircleCheck size={13} color={statusColor} style={{ marginTop: 1 }} />}
          {status.tone === 'bad' && <CircleX size={13} color={statusColor} style={{ marginTop: 1 }} />}
          <Text style={{ flexShrink: 1, fontSize: 11, lineHeight: 15, color: statusColor, textAlign: compact ? 'left' : 'center' }}>{status.text}</Text>
        </View>
      ) : !compact && disabledReason && isAdmin && hardwareId ? (
        <Text style={{ maxWidth: 150, fontSize: 10, lineHeight: 13, color: C.faint, textAlign: 'center' }}>Device offline</Text>
      ) : null}
    </View>
  );
}
