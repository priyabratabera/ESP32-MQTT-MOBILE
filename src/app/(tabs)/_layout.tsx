import { Tabs } from 'expo-router/tabs';
import { ChartColumn, Cpu, Ellipsis, Radio, ShieldAlert } from 'lucide-react-native';
import { View } from 'react-native';
import { Pill } from '@/components/ui';
import { usePoll } from '@/lib/api';
import { useSession } from '@/lib/session';
import { C } from '@/lib/theme';
import type { Summary } from '@/lib/types';

export default function TabsLayout() {
  const { data: summary } = usePoll<Summary>('dashboard/summary', 15000);
  const activeAlerts = summary?.alerts.total ?? 0;
  const { direct } = useSession();

  return (
    <Tabs
      screenOptions={{
        headerStyle: { backgroundColor: C.surface },
        headerTintColor: C.text,
        headerTitleStyle: { fontWeight: '600' },
        tabBarStyle: { backgroundColor: C.surface, borderTopColor: C.border },
        tabBarActiveTintColor: C.brandSoft,
        tabBarInactiveTintColor: C.faint,
        sceneStyle: { backgroundColor: C.bg },
        // Make it obvious the app is talking to brokers directly, without the server.
        headerRight: direct
          ? () => (
              <View style={{ marginRight: 16 }}>
                <Pill tone="info">Direct MQTT</Pill>
              </View>
            )
          : undefined,
      }}
    >
      <Tabs.Screen name="index" options={{ title: 'Live device', tabBarLabel: 'Live', tabBarIcon: ({ color, size }) => <Radio color={color} size={size} /> }} />
      <Tabs.Screen name="devices" options={{ title: 'Devices', tabBarIcon: ({ color, size }) => <Cpu color={color} size={size} /> }} />
      <Tabs.Screen
        name="alerts"
        options={{
          title: 'Alerts',
          tabBarIcon: ({ color, size }) => <ShieldAlert color={color} size={size} />,
          tabBarBadge: activeAlerts > 0 ? activeAlerts : undefined,
          tabBarBadgeStyle: { backgroundColor: '#f43f5e', color: '#fff', fontSize: 10 },
        }}
      />
      <Tabs.Screen name="analytics" options={{ title: 'Analytics', tabBarIcon: ({ color, size }) => <ChartColumn color={color} size={size} /> }} />
      <Tabs.Screen name="more" options={{ title: 'More', tabBarIcon: ({ color, size }) => <Ellipsis color={color} size={size} /> }} />
    </Tabs>
  );
}
