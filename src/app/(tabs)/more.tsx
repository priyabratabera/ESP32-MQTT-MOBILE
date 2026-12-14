import { useRouter } from 'expo-router';
import { ChevronRight, LogOut, PlugZap, Settings, SquareTerminal } from 'lucide-react-native';
import { Alert, Pressable, Text, View } from 'react-native';
import Logo from '@/components/Logo';
import Screen from '@/components/Screen';
import { Card, Dot, s, type IconType } from '@/components/ui';
import { usePoll } from '@/lib/api';
import { useSession } from '@/lib/session';
import { C } from '@/lib/theme';

function Item({ icon: Icon, label, hint, onPress, danger, last }: { icon: IconType; label: string; hint?: string; onPress: () => void; danger?: boolean; last?: boolean }) {
  return (
    <Pressable onPress={onPress} style={({ pressed }) => [s.kv, !last && s.divider, pressed && { backgroundColor: 'rgba(255,255,255,0.03)' }]} accessibilityRole="button">
      <View style={[s.row, { gap: 12, flex: 1 }]}>
        <Icon size={18} color={danger ? C.badSoft : C.brandSoft} />
        <View style={{ flex: 1 }}>
          <Text style={{ fontSize: 15, color: danger ? C.badSoft : C.text }}>{label}</Text>
          {hint ? <Text style={{ fontSize: 12, color: C.faint }}>{hint}</Text> : null}
        </View>
      </View>
      {!danger && <ChevronRight size={16} color={C.faint} />}
    </Pressable>
  );
}

export default function MoreScreen() {
  const router = useRouter();
  const { session, server, direct, signOut } = useSession();
  const health = usePoll<{ status: string; database: string; dbLatencyMs: number }>('health', 15000);
  const healthy = health.data?.status === 'ok' && !health.error;
  const user = session?.user;
  const initials = user?.fullName?.split(' ').map((p) => p[0]).slice(0, 2).join('') ?? '··';

  return (
    <Screen onRefresh={health.refresh}>
      <Logo />

      <Card style={{ padding: 16, flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        <View style={{ width: 44, height: 44, borderRadius: 12, backgroundColor: C.brand, alignItems: 'center', justifyContent: 'center' }}>
          <Text style={{ fontSize: 15, fontWeight: '700', color: C.bg }}>{initials}</Text>
        </View>
        <View style={{ flex: 1 }}>
          <Text style={{ fontSize: 16, fontWeight: '600', color: C.text }}>{user?.fullName ?? '…'}</Text>
          <Text style={{ fontSize: 12, color: C.faint }}>@{user?.username} · <Text style={{ textTransform: 'capitalize' }}>{user?.role}</Text></Text>
        </View>
      </Card>

      <Card>
        <Item icon={PlugZap} label="Device setup" hint="Register devices and their MQTT brokers" onPress={() => router.push('/setup')} />
        <Item icon={SquareTerminal} label="Device console" hint="Run console commands on the ESP32 over Wi-Fi or USB" onPress={() => router.push('/console')} />
        <Item icon={Settings} label="Account & system" hint="Profile, platform health, alert thresholds" onPress={() => router.push('/settings')} last />
      </Card>

      <Card style={{ padding: 16, gap: 6 }}>
        <View style={s.row}>
          <Dot tone={healthy ? 'good' : health.error ? 'bad' : 'muted'} pulse={healthy} size={8} />
          <Text style={{ fontSize: 13, fontWeight: '600', color: C.text }}>
            {healthy ? 'API & database online' : health.error ? 'Service unavailable' : 'Checking status…'}
          </Text>
        </View>
        <Text style={{ fontSize: 12, color: C.muted }}>
          {healthy
            ? `DB round-trip ${health.data!.dbLatencyMs} ms · checked ${health.updatedAt?.toLocaleTimeString() ?? ''}`
            : health.error
              ? health.error.message
              : 'Contacting the API…'}
        </Text>
        <Text style={{ fontSize: 12, color: C.faint }}>{direct ? 'Direct MQTT mode · no server or database; data is kept on this phone' : `Server: ${server}`}</Text>
      </Card>

      <Card>
        <Item
          icon={LogOut}
          label={direct ? 'Leave direct mode' : 'Sign out'}
          danger
          last
          onPress={() =>
            Alert.alert(direct ? 'Leave direct mode?' : 'Sign out?', direct ? 'Broker connections close. Your devices and readings stay saved on this phone.' : 'You will need to sign in again to see live data.', [
              { text: 'Cancel', style: 'cancel' },
              { text: direct ? 'Leave' : 'Sign out', style: 'destructive', onPress: () => void signOut() },
            ])
          }
        />
      </Card>
    </Screen>
  );
}
