import { ArrowRight, CircleAlert, Eye, EyeOff, Lock, RadioTower, Server, ShieldCheck, User } from 'lucide-react-native';
import { useRef, useState } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, Text, TextInput, View, type TextInputInstance } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { SkyBackground, SkyInfo, useLiveSky } from '@/components/login/LiveSky';
import NetworkScene from '@/components/login/NetworkScene';
import Logo from '@/components/Logo';
import { Button, Pill, Switch, s } from '@/components/ui';
import { useSession } from '@/lib/session';
import { C, TONE } from '@/lib/theme';

function Field({ icon: Icon, children }: { icon: typeof User; children: React.ReactNode }) {
  return (
    <View style={{ justifyContent: 'center' }}>
      <View style={{ position: 'absolute', left: 12, zIndex: 1 }} pointerEvents="none">
        <Icon size={16} color={C.faint} />
      </View>
      {children}
    </View>
  );
}

export default function LoginScreen() {
  const { signIn, signInDirect, server: savedServer, rememberedUser, expired } = useSession();
  const [directMode, setDirectMode] = useState(false);
  const [server, setServer] = useState(savedServer);
  const [username, setUsername] = useState(rememberedUser ?? '');
  const [password, setPassword] = useState('');
  const [remember, setRemember] = useState(!!rememberedUser);
  const [show, setShow] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(expired ? 'Your session has expired. Please sign in again.' : null);
  const userRef = useRef<TextInputInstance>(null);
  const pwRef = useRef<TextInputInstance>(null);
  const sky = useLiveSky();

  async function enterDirect() {
    setLoading(true);
    setError(null);
    try {
      await signInDirect();
    } catch (e) {
      setError((e as Error).message);
      setLoading(false);
    }
  }

  async function onSubmit() {
    if (!server.trim()) return setError('Enter the address of your SensorOps API server.');
    if (!username.trim() || !password) return setError('Enter your username and password.');
    setLoading(true);
    setError(null);
    try {
      await signIn(server, username, password, remember);
      // The root layout's guard switches to the dashboard once the session is set.
    } catch (e) {
      setError((e as Error).message);
      setLoading(false);
    }
  }

  return (
    <View style={{ flex: 1, backgroundColor: C.bg }}>
      {/* ambient glow + the real sky above the viewer right now */}
      <View pointerEvents="none" style={{ position: 'absolute', top: -120, left: -120, width: 360, height: 360, borderRadius: 180, backgroundColor: 'rgba(20,184,166,0.08)' }} />
      <View pointerEvents="none" style={{ position: 'absolute', bottom: -140, right: -100, width: 320, height: 320, borderRadius: 160, backgroundColor: 'rgba(212,167,44,0.06)' }} />
      <SkyBackground sky={sky} />
    <SafeAreaView style={{ flex: 1 }}>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView contentContainerStyle={{ flexGrow: 1, padding: 20, justifyContent: 'center' }} keyboardShouldPersistTaps="handled">
          <Logo />
          <View style={{ marginTop: 28 }}>
            <Pill tone="info">Live network topology</Pill>
            <Text style={{ marginTop: 14, fontSize: 28, fontWeight: '600', lineHeight: 33, color: C.textStrong, letterSpacing: -0.5 }}>
              Every sensor. Every signal. <Text style={{ color: C.brand }}>One console.</Text>
            </Text>
            <Text style={{ marginTop: 8, fontSize: 14, lineHeight: 20, color: C.muted }}>
              Monitor ESP32 devices from the edge to orbit and back. Tap any node to inspect its live link.
            </Text>
            <View style={{ marginTop: 12 }}>
              <SkyInfo sky={sky} />
            </View>
          </View>

          <View style={{ marginTop: 16 }}>
            <NetworkScene />
          </View>

          <View style={{ marginTop: 20, gap: 16, borderRadius: 16, borderWidth: 1, borderColor: 'rgba(255,255,255,0.06)', backgroundColor: 'rgba(10,17,32,0.78)', padding: 16 }}>
            <View>
              <Text style={{ fontSize: 22, fontWeight: '600', color: C.textStrong, letterSpacing: -0.3 }}>Welcome back</Text>
              <Text style={{ marginTop: 4, fontSize: 14, color: C.muted }}>Sign in to the SensorOps operations console.</Text>
            </View>
            {error && (
              <View accessibilityRole="alert" style={[s.banner, { borderColor: TONE.bad.border, backgroundColor: TONE.bad.bg, alignItems: 'flex-start' }]}>
                <CircleAlert size={16} color={C.badSoft} style={{ marginTop: 1 }} />
                <Text style={{ flex: 1, color: '#fecdd3', fontSize: 13 }}>{error}</Text>
              </View>
            )}

            <View style={[s.row, { gap: 12, borderRadius: 12, borderWidth: 1, padding: 14, borderColor: directMode ? TONE.info.border : C.border, backgroundColor: directMode ? TONE.info.bg : C.fill }]}>
              <RadioTower size={18} color={directMode ? C.brandSoft : C.muted} />
              <View style={{ flex: 1 }}>
                <Text style={{ fontSize: 14, fontWeight: '500', color: C.text }}>Direct MQTT mode (no database)</Text>
                <Text style={{ fontSize: 12, color: C.faint }}>Skip the SensorOps server and database. The phone connects to your MQTT broker itself.</Text>
              </View>
              <Switch on={directMode} onChange={(v) => { setDirectMode(v); setError(null); }} label="Direct MQTT mode" disabled={loading} />
            </View>

            {directMode ? (
              <>
                <Text style={{ fontSize: 13, lineHeight: 19, color: C.muted }}>
                  The app won’t contact the SensorOps API or its database. Add your devices and broker details in Device setup; live data, LED and
                  power commands go straight between this phone and the broker. Readings and alerts are kept on this phone.
                </Text>
                <Text style={{ fontSize: 12, lineHeight: 17, color: C.faint }}>
                  Brokers on ws:// or wss:// work everywhere. mqtt:// and mqtts:// work in the installed app build (not in Expo Go).
                </Text>
                <Button title="Continue in direct mode" icon={loading ? undefined : ArrowRight} loading={loading} onPress={enterDirect} style={{ paddingVertical: 13, marginTop: 4 }} />
              </>
            ) : (
              <>
                <View style={{ gap: 6 }}>
                  <Text style={{ fontSize: 12, fontWeight: '500', color: C.textDim }}>API server</Text>
                  <Field icon={Server}>
                    <TextInput
                      style={[s.input, { paddingLeft: 38 }]}
                      value={server}
                      onChangeText={setServer}
                      placeholder="http://192.168.1.20:4000"
                      placeholderTextColor={C.faint}
                      autoCapitalize="none"
                      autoCorrect={false}
                      keyboardType="url"
                      textContentType="URL"
                      returnKeyType="next"
                      onSubmitEditing={() => userRef.current?.focus()}
                      editable={!loading}
                    />
                  </Field>
                  <Text style={{ fontSize: 11, color: C.faint }}>The NestJS API’s address as seen from this phone (not localhost).</Text>
                </View>

                <View style={{ gap: 6 }}>
                  <Text style={{ fontSize: 12, fontWeight: '500', color: C.textDim }}>Username</Text>
                  <Field icon={User}>
                    <TextInput
                      ref={userRef}
                      style={[s.input, { paddingLeft: 38 }]}
                      value={username}
                      onChangeText={setUsername}
                      placeholder="Enter your username"
                      placeholderTextColor={C.faint}
                      autoCapitalize="none"
                      autoCorrect={false}
                      autoComplete="username"
                      textContentType="username"
                      returnKeyType="next"
                      onSubmitEditing={() => pwRef.current?.focus()}
                      editable={!loading}
                    />
                  </Field>
                </View>

                <View style={{ gap: 6 }}>
                  <Text style={{ fontSize: 12, fontWeight: '500', color: C.textDim }}>Password</Text>
                  <Field icon={Lock}>
                    <TextInput
                      ref={pwRef}
                      style={[s.input, { paddingLeft: 38, paddingRight: 44 }]}
                      value={password}
                      onChangeText={setPassword}
                      placeholder="Enter your password"
                      placeholderTextColor={C.faint}
                      secureTextEntry={!show}
                      autoCapitalize="none"
                      autoComplete="current-password"
                      textContentType="password"
                      returnKeyType="go"
                      onSubmitEditing={onSubmit}
                      editable={!loading}
                    />
                    <Pressable onPress={() => setShow((v) => !v)} hitSlop={10} style={{ position: 'absolute', right: 12 }} accessibilityLabel={show ? 'Hide password' : 'Show password'}>
                      {show ? <EyeOff size={18} color={C.faint} /> : <Eye size={18} color={C.faint} />}
                    </Pressable>
                  </Field>
                </View>

                <Pressable onPress={() => setRemember((r) => !r)} style={[s.row, { gap: 10 }]} accessibilityRole="checkbox" accessibilityState={{ checked: remember }}>
                  <View style={{ width: 18, height: 18, borderRadius: 4, borderWidth: 1, borderColor: remember ? C.brand : 'rgba(255,255,255,0.2)', backgroundColor: remember ? C.brandStrong : 'transparent', alignItems: 'center', justifyContent: 'center' }}>
                    {remember && <Text style={{ color: C.bg, fontSize: 12, fontWeight: '800', lineHeight: 14 }}>✓</Text>}
                  </View>
                  <Text style={{ fontSize: 14, color: C.muted }}>Remember my username</Text>
                </Pressable>

                <Button title={loading ? 'Authenticating…' : 'Sign in to console'} icon={loading ? undefined : ArrowRight} loading={loading} onPress={onSubmit} style={{ paddingVertical: 13, marginTop: 4 }} />
                <Text style={{ textAlign: 'center', fontSize: 12, color: C.faint }}>Forgot your password? Contact your platform administrator.</Text>
              </>
            )}

            <View style={[s.row, { gap: 12, borderRadius: 10, borderWidth: 1, borderColor: 'rgba(255,255,255,0.06)', backgroundColor: 'rgba(255,255,255,0.02)', paddingHorizontal: 14, paddingVertical: 12 }]}>
              <ShieldCheck size={20} color={C.good} />
              <Text style={{ flex: 1, fontSize: 12, lineHeight: 17, color: C.muted }}>
                Sessions use signed tokens kept in the phone’s secure storage. Repeated failed attempts are rate-limited.
              </Text>
            </View>
          </View>

          <Text style={{ marginTop: 24, textAlign: 'center', fontSize: 11, color: '#475569' }}>
            © {new Date().getFullYear()} SensorOps Platform · v1.0.0
          </Text>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
    </View>
  );
}
