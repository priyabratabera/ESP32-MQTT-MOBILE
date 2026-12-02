import { useQueryClient } from '@tanstack/react-query';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { ChevronDown, CircleCheck, Eye, EyeOff, PlugZap, RefreshCw, TriangleAlert } from 'lucide-react-native';
import { useMemo, useState, type ReactNode } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Platform, Pressable, ScrollView, Text, TextInput, View, type TextInputProps } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { z } from 'zod';
import { Banner, Button, Segmented, Switch, s } from '@/components/ui';
import { api } from '@/lib/api';
import { CONNECTIONS_KEY, type ConnectionRecord } from '@/lib/connections';
import { TCP_UNAVAILABLE, tcpAvailable } from '@/lib/direct/transport';
import { useSession } from '@/lib/session';
import { C, MONO, TONE } from '@/lib/theme';

/* ------------------------------------------------------------------ */
/*  Form model + validation (mirrors the web console and backend DTO)  */
/* ------------------------------------------------------------------ */

type Protocol = ConnectionRecord['protocol'];

interface FormValues {
  deviceId: string; deviceName: string; deviceType: ConnectionRecord['device']['type']; location: string; zone: string;
  name: string; protocol: Protocol; host: string; port: string; path: string; clientId: string; username: string; password: string;
  rejectUnauthorized: boolean; certificateMode: ConnectionRecord['certificateMode']; caCert: string; alpn: string;
  mqttVersion: ConnectionRecord['mqttVersion']; connectTimeoutSec: string; keepAliveSec: string; autoReconnect: boolean; reconnectPeriodMs: string;
  topicsText: string; qos: '0' | '1' | '2'; commandTopic: string;
}

const HOST_RE = /^[A-Za-z0-9.-]+$|^\[[0-9a-fA-F:]+\]$/;
const TOPIC_RE = /^(?!.*#.)[^\s]+$/;
const int = (lo: number, hi: number) => z.string().trim().min(1, 'Required').regex(/^\d+$/, 'Whole number').transform(Number).pipe(z.number().min(lo, `Min ${lo}`).max(hi, `Max ${hi}`));

const splitTopics = (text: string) => text.split(/[\n,]/).map((t) => t.trim()).filter(Boolean);

const schema = z
  .object({
    deviceId: z.string().trim().min(1, 'Required').max(32).regex(/^[\w.:-]+$/, 'Letters, digits and _ . : - only'),
    deviceName: z.string().trim().min(1, 'Required').max(120),
    deviceType: z.enum(['environmental', 'air_quality', 'power', 'gateway']),
    location: z.string().trim().max(120),
    zone: z.string().trim().max(60),
    name: z.string().trim().min(1, 'Required').max(80),
    protocol: z.enum(['mqtt', 'mqtts', 'ws', 'wss']),
    host: z
      .string()
      .trim()
      .min(1, 'Required')
      .max(253)
      .refine((v) => !/^[a-z]+:\/\//i.test(v), 'Enter the host only — pick the protocol above')
      .refine((v) => !v.includes(':') || v.startsWith('['), 'Enter the port in the Port field')
      .refine((v) => HOST_RE.test(v), 'Not a valid hostname or IP address'),
    port: int(1, 65535),
    path: z.string().trim().regex(/^\/[\w\-./]*$/, 'Must start with /').max(120),
    clientId: z.string().trim().min(1, 'Required').max(128),
    username: z.string().trim().max(128),
    password: z.string().max(512),
    rejectUnauthorized: z.boolean(),
    certificateMode: z.enum(['ca_signed', 'self_signed']),
    caCert: z.string(),
    alpn: z.string().trim().max(120),
    mqttVersion: z.enum(['3.1', '3.1.1', '5.0']),
    connectTimeoutSec: int(1, 120),
    keepAliveSec: int(0, 3600),
    autoReconnect: z.boolean(),
    reconnectPeriodMs: int(500, 600000),
    topicsText: z.string(),
    qos: z.enum(['0', '1', '2']).transform(Number),
    commandTopic: z.string().trim().max(255).refine((v) => !v || /^[^#+\s]+$/.test(v), 'No wildcards (+ #) or spaces'),
  })
  .superRefine((v, ctx) => {
    const topics = splitTopics(v.topicsText);
    if (!topics.length) ctx.addIssue({ path: ['topicsText'], code: 'custom', message: 'Add at least one topic to subscribe to' });
    const bad = topics.find((t) => !TOPIC_RE.test(t));
    if (bad) ctx.addIssue({ path: ['topicsText'], code: 'custom', message: `Invalid topic "${bad}" — # is only allowed at the end` });
    if (topics.length > 20) ctx.addIssue({ path: ['topicsText'], code: 'custom', message: 'At most 20 topics' });
    const tls = v.protocol === 'mqtts' || v.protocol === 'wss';
    if (tls && v.certificateMode === 'self_signed' && v.rejectUnauthorized && !v.caCert.trim()) {
      ctx.addIssue({ path: ['caCert'], code: 'custom', message: 'Paste the CA certificate, or turn off SSL Secure' });
    }
    if (v.caCert.trim() && !/-----BEGIN CERTIFICATE-----[\s\S]+-----END CERTIFICATE-----/.test(v.caCert)) {
      ctx.addIssue({ path: ['caCert'], code: 'custom', message: 'Must be a PEM certificate (-----BEGIN CERTIFICATE-----)' });
    }
  });
type Parsed = z.output<typeof schema>;
type Errors = Partial<Record<keyof FormValues, string>>;

const BROKER_FIELDS: Array<keyof FormValues> = ['protocol', 'host', 'port', 'path', 'clientId', 'username', 'caCert', 'connectTimeoutSec', 'keepAliveSec', 'reconnectPeriodMs'];
const DEFAULT_PORT: Record<Protocol, number> = { mqtt: 1883, mqtts: 8883, ws: 8083, wss: 8084 };
const newClientId = () => `sensorops-${Math.random().toString(16).slice(2, 10)}`;

function defaults(c?: ConnectionRecord): FormValues {
  if (!c) {
    return {
      deviceId: '', deviceName: '', deviceType: 'environmental', location: '', zone: '',
      name: '', protocol: 'mqtts', host: '', port: '8883', path: '/mqtt', clientId: newClientId(), username: '', password: '',
      rejectUnauthorized: true, certificateMode: 'ca_signed', caCert: '', alpn: '',
      mqttVersion: '5.0', connectTimeoutSec: '10', keepAliveSec: '60', autoReconnect: true, reconnectPeriodMs: '4000',
      topicsText: '', qos: '1', commandTopic: '',
    };
  }
  return {
    deviceId: c.device.hardwareId, deviceName: c.device.name, deviceType: c.device.type, location: c.device.location ?? '', zone: c.device.zone === 'Default' ? '' : c.device.zone,
    name: c.name, protocol: c.protocol, host: c.host, port: String(c.port), path: c.path || '/mqtt', clientId: c.clientId, username: c.username ?? '', password: '',
    rejectUnauthorized: c.rejectUnauthorized, certificateMode: c.certificateMode, caCert: c.caCert ?? '', alpn: c.alpn ?? '',
    mqttVersion: c.mqttVersion, connectTimeoutSec: String(c.connectTimeoutSec), keepAliveSec: String(c.keepAliveSec), autoReconnect: c.autoReconnect,
    reconnectPeriodMs: String(c.reconnectPeriodMs), topicsText: c.topics.join('\n'), qos: String(c.qos) as FormValues['qos'], commandTopic: c.commandTopic ?? '',
  };
}

function brokerBody(v: Parsed, editing?: ConnectionRecord) {
  const tls = v.protocol === 'mqtts' || v.protocol === 'wss';
  return {
    protocol: v.protocol,
    host: v.host,
    port: v.port,
    path: v.path,
    clientId: v.clientId,
    username: v.username || null,
    // blank password while editing = keep the stored one
    ...(v.password || !editing ? { password: v.password } : {}),
    rejectUnauthorized: tls ? v.rejectUnauthorized : true,
    certificateMode: v.certificateMode,
    caCert: tls && v.certificateMode === 'self_signed' ? v.caCert.trim() || null : null,
    alpn: v.alpn || null,
    mqttVersion: v.mqttVersion,
    connectTimeoutSec: v.connectTimeoutSec,
    keepAliveSec: v.keepAliveSec,
    autoReconnect: v.autoReconnect,
    reconnectPeriodMs: v.reconnectPeriodMs,
  };
}

function issuesToErrors(issues: z.core.$ZodIssue[]): Errors {
  const out: Errors = {};
  for (const i of issues) {
    const k = i.path[0] as keyof FormValues;
    if (k && !out[k]) out[k] = i.message;
  }
  return out;
}

/* ------------------------------------------------------------------ */
/*  Widgets                                                             */
/* ------------------------------------------------------------------ */

function Field({ label, required, error, hint, children }: { label: string; required?: boolean; error?: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <View style={{ gap: 6 }}>
      <Text style={{ fontSize: 12, fontWeight: '500', color: C.textDim }}>
        {required && <Text style={{ color: C.bad }}>* </Text>}
        {label}
      </Text>
      {children}
      {error ? <Text style={{ fontSize: 11.5, color: C.badSoft }}>{error}</Text> : hint ? (typeof hint === 'string' ? <Text style={{ fontSize: 11.5, color: C.faint }}>{hint}</Text> : hint) : null}
    </View>
  );
}

function Input({ error, mono, style, ...p }: TextInputProps & { error?: string; mono?: boolean }) {
  return (
    <TextInput
      placeholderTextColor={C.faint}
      autoCapitalize="none"
      autoCorrect={false}
      {...p}
      style={[s.input, mono && { fontFamily: MONO, fontSize: 14 }, error ? { borderColor: TONE.bad.border } : null, p.multiline && { minHeight: 96, textAlignVertical: 'top' }, style]}
    />
  );
}

function Section({ title, subtitle, children, collapsible, defaultOpen = true }: { title: string; subtitle?: string; children: ReactNode; collapsible?: boolean; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <View style={{ borderRadius: 14, borderWidth: 1, borderColor: 'rgba(255,255,255,0.06)', backgroundColor: C.surface }}>
      <Pressable disabled={!collapsible} onPress={() => setOpen((o) => !o)} style={[s.row, { justifyContent: 'space-between', paddingHorizontal: 16, paddingVertical: 14 }]}>
        <View>
          <Text style={{ fontSize: 14, fontWeight: '600', color: C.text }}>{title}</Text>
          {subtitle ? <Text style={{ fontSize: 11.5, color: C.faint }}>{subtitle}</Text> : null}
        </View>
        {collapsible && <ChevronDown size={16} color={C.faint} style={{ transform: [{ rotate: open ? '180deg' : '0deg' }] }} />}
      </Pressable>
      {open && <View style={{ gap: 16, borderTopWidth: 1, borderTopColor: 'rgba(255,255,255,0.05)', padding: 16 }}>{children}</View>}
    </View>
  );
}

function ToggleRow({ title, hint, on, onChange }: { title: string; hint: string; on: boolean; onChange: (v: boolean) => void }) {
  return (
    <View style={[s.row, { justifyContent: 'space-between', gap: 12 }]}>
      <View style={{ flex: 1 }}>
        <Text style={{ fontSize: 14, color: C.text }}>{title}</Text>
        <Text style={{ fontSize: 11.5, color: C.faint }}>{hint}</Text>
      </View>
      <Switch on={on} onChange={onChange} label={title} />
    </View>
  );
}

function Choice<T extends string>({ value, options, onChange }: { value: T; options: Array<{ value: T; label: string }>; onChange: (v: T) => void }) {
  return (
    <View style={{ gap: 8 }}>
      {options.map((o) => {
        const active = o.value === value;
        return (
          <Pressable key={o.value} onPress={() => onChange(o.value)} style={[s.row, { gap: 10 }]} accessibilityRole="radio" accessibilityState={{ checked: active }}>
            <View style={{ width: 18, height: 18, borderRadius: 9, borderWidth: 1.5, borderColor: active ? C.brand : 'rgba(255,255,255,0.25)', alignItems: 'center', justifyContent: 'center' }}>
              {active && <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: C.brand }} />}
            </View>
            <Text style={{ fontSize: 14, color: C.textDim }}>{o.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/* ------------------------------------------------------------------ */
/*  Screen                                                              */
/* ------------------------------------------------------------------ */

export default function ConnectionFormScreen() {
  const router = useRouter();
  const qc = useQueryClient();
  const { id } = useLocalSearchParams<{ id?: string }>();
  const { direct } = useSession();
  const insets = useSafeAreaInsets();
  const editing = useMemo(() => (id ? qc.getQueryData<ConnectionRecord[]>(CONNECTIONS_KEY)?.find((c) => c.id === id) : undefined), [id, qc]);

  const [v, setV] = useState<FormValues>(() => defaults(editing));
  const [errors, setErrors] = useState<Errors>({});
  const [portTouched, setPortTouched] = useState(!!editing);
  const [showPw, setShowPw] = useState(false);
  const [test, setTest] = useState<{ state: 'idle' | 'running' | 'ok' | 'fail'; msg?: string }>({ state: 'idle' });
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const tls = v.protocol === 'mqtts' || v.protocol === 'wss';
  const isWs = v.protocol === 'ws' || v.protocol === 'wss';

  const set = <K extends keyof FormValues>(k: K, val: FormValues[K]) => {
    setV((p) => ({ ...p, [k]: val }));
    if (errors[k]) setErrors((e) => ({ ...e, [k]: undefined }));
  };
  // Default port follows the protocol unless the user typed their own.
  const setProtocol = (p: Protocol) => setV((prev) => ({ ...prev, protocol: p, port: portTouched ? prev.port : String(DEFAULT_PORT[p]) }));
  const toggleTls = (on: boolean) => setProtocol(on ? (isWs ? 'wss' : 'mqtts') : isWs ? 'ws' : 'mqtt');

  async function runTest() {
    // Validate only the broker fields: the device and topic sections may still be incomplete.
    const broker = schema.safeParse({ ...v, deviceId: 'x', deviceName: 'x', name: 'x', location: '', zone: '', topicsText: 'x', commandTopic: '' });
    if (!broker.success) {
      const all = issuesToErrors(broker.error.issues);
      setErrors((e) => ({ ...e, ...Object.fromEntries(BROKER_FIELDS.filter((k) => all[k]).map((k) => [k, all[k]])) }));
      return setTest({ state: 'fail', msg: 'Fix the highlighted broker fields first' });
    }
    setTest({ state: 'running' });
    try {
      const r = await api<{ ok: boolean; latencyMs: number; error?: string }>('mqtt/test', {
        method: 'POST',
        body: JSON.stringify({ ...brokerBody(broker.data, editing), ...(editing && !v.password ? { connectionId: editing.id } : {}) }),
      });
      setTest(r.ok ? { state: 'ok', msg: `Connected in ${r.latencyMs} ms` } : { state: 'fail', msg: r.error ?? 'Connection failed' });
    } catch (e) {
      setTest({ state: 'fail', msg: (e as Error).message });
    }
  }

  async function onSubmit() {
    setSaveError(null);
    const r = schema.safeParse(v);
    if (!r.success) {
      setErrors(issuesToErrors(r.error.issues));
      return setSaveError('Fix the highlighted fields.');
    }
    setErrors({});
    const p = r.data;
    const body = {
      ...brokerBody(p, editing),
      deviceId: p.deviceId, deviceName: p.deviceName, deviceType: p.deviceType, location: p.location, zone: p.zone,
      name: p.name, topics: splitTopics(p.topicsText), qos: p.qos, commandTopic: p.commandTopic || null,
    };
    setSaving(true);
    try {
      await api(editing ? `mqtt/connections/${editing.id}` : 'mqtt/connections', { method: editing ? 'PATCH' : 'POST', body: JSON.stringify(body) });
      await qc.invalidateQueries({ queryKey: CONNECTIONS_KEY });
      router.back();
    } catch (e) {
      setSaveError((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  if (id && !editing) {
    return (
      <View style={{ flex: 1, backgroundColor: C.bg, padding: 16 }}>
        <Stack.Screen options={{ title: 'Edit device' }} />
        <Banner tone="bad">This connection could not be found. Go back and pull to refresh.</Banner>
      </View>
    );
  }

  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: C.bg }} behavior={Platform.OS === 'ios' ? 'padding' : undefined} keyboardVerticalOffset={Platform.OS === 'ios' ? 64 : 0}>
      <Stack.Screen options={{ title: editing ? `Edit ${editing.device.hardwareId}` : 'Add device' }} />
      {/* ---------- Actions: pinned at the top, clear of the system navigation bar ---------- */}
      <View style={{ gap: 10, borderBottomWidth: 1, borderBottomColor: C.border, backgroundColor: C.surface, paddingHorizontal: 16, paddingVertical: 12 }}>
        <View style={{ flexDirection: 'row', gap: 10 }}>
          <Button title="Test" icon={PlugZap} variant="ghost" onPress={runTest} loading={test.state === 'running'} />
          <Button title={editing ? 'Save & reconnect' : 'Add device & connect'} onPress={onSubmit} loading={saving} style={{ flex: 1 }} />
        </View>
        {test.state !== 'idle' && (
          <View
            accessibilityRole="text"
            style={[s.banner, {
              paddingVertical: 8,
              borderColor: test.state === 'ok' ? TONE.good.border : test.state === 'fail' ? TONE.bad.border : C.border,
              backgroundColor: test.state === 'ok' ? TONE.good.bg : test.state === 'fail' ? TONE.bad.bg : C.fill,
            }]}
          >
            {test.state === 'running' ? <ActivityIndicator size="small" color={C.textDim} /> : test.state === 'ok' ? <CircleCheck size={14} color={C.goodSoft} /> : <TriangleAlert size={14} color={C.badSoft} />}
            <Text style={{ flex: 1, fontSize: 12, color: test.state === 'ok' ? '#a7f3d0' : test.state === 'fail' ? '#fecdd3' : C.textDim }}>
              {test.state === 'running' ? 'Connecting to broker…' : test.msg}
            </Text>
          </View>
        )}
        {saveError && <Banner tone="bad">{saveError}</Banner>}
      </View>
      <ScrollView contentContainerStyle={{ padding: 16, gap: 14, paddingBottom: 24 + insets.bottom }} keyboardShouldPersistTaps="handled">
        <Text style={s.sub}>{direct ? 'Device identity and the MQTT broker this phone connects to.' : 'Device identity and the MQTT broker the dashboard backend subscribes to.'}</Text>

        {/* ---------- Device ---------- */}
        <Section title="Device" subtitle="Must match the device_id field in the payloads">
          <Field label="Device ID" required error={errors.deviceId} hint="e.g. ESP32-001">
            <Input mono value={v.deviceId} onChangeText={(t) => set('deviceId', t)} placeholder="ESP32-001" error={errors.deviceId} />
          </Field>
          <Field label="Display name" required error={errors.deviceName}>
            <Input value={v.deviceName} onChangeText={(t) => set('deviceName', t)} placeholder="Living Room Sensor" autoCapitalize="words" error={errors.deviceName} />
          </Field>
          <Field label="Type">
            <Choice
              value={v.deviceType}
              onChange={(t) => set('deviceType', t)}
              options={[
                { value: 'environmental', label: 'Environmental (temp / humidity)' },
                { value: 'air_quality', label: 'Air quality' },
                { value: 'power', label: 'Power meter' },
                { value: 'gateway', label: 'Gateway' },
              ]}
            />
          </Field>
          <Field label="Zone" error={errors.zone} hint="Optional grouping, e.g. Home, Factory A">
            <Input value={v.zone} onChangeText={(t) => set('zone', t)} placeholder="Home" autoCapitalize="words" />
          </Field>
          <Field label="Location" error={errors.location} hint="Optional — updated automatically from the payload's location">
            <Input value={v.location} onChangeText={(t) => set('location', t)} placeholder="Living room" autoCapitalize="sentences" />
          </Field>
        </Section>

        {/* ---------- Broker ---------- */}
        <Section title="MQTT broker" subtitle={direct ? 'Connection made by this phone' : 'Connection used by the dashboard backend'}>
          <Field label="Connection name" required error={errors.name}>
            <Input value={v.name} onChangeText={(t) => set('name', t)} placeholder="OracleServer" error={errors.name} />
          </Field>
          <Field label="Protocol">
            <Segmented value={v.protocol} onChange={setProtocol} options={[{ value: 'mqtt', label: 'mqtt' }, { value: 'mqtts', label: 'mqtts' }, { value: 'ws', label: 'ws' }, { value: 'wss', label: 'wss' }]} />
          </Field>
          {direct && !isWs && !tcpAvailable() && <Banner tone="warn">{TCP_UNAVAILABLE}</Banner>}
          <Field label="Host" required error={errors.host}>
            <Input mono value={v.host} onChangeText={(t) => set('host', t)} placeholder="broker.example.com" keyboardType="url" error={errors.host} />
          </Field>
          <View style={{ flexDirection: 'row', gap: 12 }}>
            <View style={{ flex: 1 }}>
              <Field label="Port" required error={errors.port}>
                <Input mono value={v.port} onChangeText={(t) => { setPortTouched(true); set('port', t); }} keyboardType="number-pad" error={errors.port} />
              </Field>
            </View>
            {isWs && (
              <View style={{ flex: 1.4 }}>
                <Field label="WebSocket path" error={errors.path}>
                  <Input mono value={v.path} onChangeText={(t) => set('path', t)} error={errors.path} />
                </Field>
              </View>
            )}
          </View>
          <Field
            label="Client ID"
            required
            error={errors.clientId}
            hint={<Text style={{ fontSize: 11.5, color: 'rgba(252,211,77,0.85)' }}>Must be unique on the broker — don’t reuse the ESP32’s own client ID, or the broker will disconnect one of them.</Text>}
          >
            <View style={[s.row]}>
              <Input mono value={v.clientId} onChangeText={(t) => set('clientId', t)} style={{ flex: 1 }} error={errors.clientId} />
              <Pressable onPress={() => set('clientId', newClientId())} style={[s.btn, { backgroundColor: 'rgba(255,255,255,0.04)', borderWidth: 1, borderColor: C.border, paddingHorizontal: 12 }]} accessibilityLabel="Generate a new client ID">
                <RefreshCw size={16} color={C.textDim} />
              </Pressable>
            </View>
          </Field>
          <Field label="Username" error={errors.username}>
            <Input value={v.username} onChangeText={(t) => set('username', t)} autoComplete="off" />
          </Field>
          <Field label="Password" error={errors.password} hint={editing?.hasPassword ? 'Leave blank to keep the stored password' : direct ? 'Stored in this phone’s secure keychain' : 'Stored encrypted on the server (AES-256-GCM)'}>
            <View style={{ justifyContent: 'center' }}>
              <Input
                value={v.password}
                onChangeText={(t) => set('password', t)}
                secureTextEntry={!showPw}
                autoComplete="off"
                textContentType="none"
                placeholder={editing?.hasPassword ? '•••••••• (unchanged)' : ''}
                style={{ paddingRight: 44 }}
              />
              <Pressable onPress={() => setShowPw((x) => !x)} hitSlop={10} style={{ position: 'absolute', right: 12 }} accessibilityLabel={showPw ? 'Hide password' : 'Show password'}>
                {showPw ? <EyeOff size={18} color={C.faint} /> : <Eye size={18} color={C.faint} />}
              </Pressable>
            </View>
          </Field>
        </Section>

        {/* ---------- TLS ---------- */}
        <Section title="Security" subtitle="SSL/TLS settings">
          <ToggleRow title="SSL/TLS" hint={`Encrypt the connection (${tls ? v.protocol : 'off'})`} on={tls} onChange={toggleTls} />
          {tls && (
            <>
              <ToggleRow title="SSL Secure" hint="Verify the broker certificate and hostname" on={v.rejectUnauthorized} onChange={(x) => set('rejectUnauthorized', x)} />
              {!v.rejectUnauthorized && <Banner tone="warn">Certificate verification is off — the connection is encrypted but the broker’s identity is not checked.</Banner>}
              <Field label="Certificate">
                <Choice
                  value={v.certificateMode}
                  onChange={(x) => set('certificateMode', x)}
                  options={[{ value: 'ca_signed', label: 'CA signed server certificate' }, { value: 'self_signed', label: 'CA or self-signed certificate' }]}
                />
              </Field>
              {direct && v.certificateMode === 'self_signed' && (
                <Banner tone="warn">
                  In direct mode the phone checks the broker against its own trusted certificates, so a custom CA can’t be used. For a self-signed broker, turn off SSL Secure.
                </Banner>
              )}
              {v.certificateMode === 'self_signed' && (
                <Field label="CA certificate (PEM)" error={errors.caCert}>
                  <Input mono multiline value={v.caCert} onChangeText={(t) => set('caCert', t)} placeholder={'-----BEGIN CERTIFICATE-----\n…\n-----END CERTIFICATE-----'} style={{ fontSize: 11, minHeight: 120 }} error={errors.caCert} />
                </Field>
              )}
              <Field label="ALPN" error={errors.alpn} hint="Optional, comma-separated (e.g. mqtt)">
                <Input mono value={v.alpn} onChangeText={(t) => set('alpn', t)} />
              </Field>
            </>
          )}
        </Section>

        {/* ---------- Topics ---------- */}
        <Section title="Topics" subtitle="What the dashboard subscribes and publishes to">
          <Field label="Subscribe topics" required error={errors.topicsText} hint="One per line. Wildcards: + (one level), # (all below).">
            <Input
              mono
              multiline
              value={v.topicsText}
              onChangeText={(t) => set('topicsText', t)}
              placeholder={`devices/${v.deviceId || 'ESP32-001'}/telemetry\ndevices/${v.deviceId || 'ESP32-001'}/status`}
              style={{ fontSize: 12 }}
              error={errors.topicsText}
            />
          </Field>
          <Field label="QoS">
            <Segmented value={v.qos} onChange={(q) => set('qos', q)} options={[{ value: '0', label: '0 · at most once' }, { value: '1', label: '1 · at least' }, { value: '2', label: '2 · exactly' }]} />
          </Field>
          <Field label="Command topic" error={errors.commandTopic} hint="Optional · enables LED / power controls. {device_id} is replaced.">
            <Input mono value={v.commandTopic} onChangeText={(t) => set('commandTopic', t)} placeholder="devices/{device_id}/cmd" style={{ fontSize: 12 }} error={errors.commandTopic} />
          </Field>
        </Section>

        {/* ---------- Advanced ---------- */}
        <Section title="Advanced" collapsible defaultOpen={false}>
          <Field label="MQTT version">
            <Segmented value={v.mqttVersion} onChange={(x) => set('mqttVersion', x)} options={['5.0', '3.1.1', '3.1'] as const} />
          </Field>
          <View style={{ flexDirection: 'row', gap: 12 }}>
            <View style={{ flex: 1 }}>
              <Field label="Connect timeout (s)" error={errors.connectTimeoutSec}>
                <Input mono value={v.connectTimeoutSec} onChangeText={(t) => set('connectTimeoutSec', t)} keyboardType="number-pad" error={errors.connectTimeoutSec} />
              </Field>
            </View>
            <View style={{ flex: 1 }}>
              <Field label="Keep alive (s)" error={errors.keepAliveSec}>
                <Input mono value={v.keepAliveSec} onChangeText={(t) => set('keepAliveSec', t)} keyboardType="number-pad" error={errors.keepAliveSec} />
              </Field>
            </View>
          </View>
          <ToggleRow title="Auto reconnect" hint="Reconnect automatically after a drop" on={v.autoReconnect} onChange={(x) => set('autoReconnect', x)} />
          {v.autoReconnect && (
            <Field label="Reconnect period (ms)" error={errors.reconnectPeriodMs}>
              <Input mono value={v.reconnectPeriodMs} onChangeText={(t) => set('reconnectPeriodMs', t)} keyboardType="number-pad" error={errors.reconnectPeriodMs} />
            </Field>
          )}
        </Section>
      </ScrollView>

    </KeyboardAvoidingView>
  );
}
