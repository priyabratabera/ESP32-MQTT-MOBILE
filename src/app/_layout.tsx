import { QueryClient, QueryClientProvider, focusManager } from '@tanstack/react-query';
import { DarkTheme, Stack, ThemeProvider } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useState } from 'react';
import { ActivityIndicator, AppState, Platform, View } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import '@/lib/direct/native';
import { deviceFeed } from '@/lib/device-feed';
import { useLiveConnection } from '@/lib/live-socket';
import { SessionProvider, useSession } from '@/lib/session';
import { C } from '@/lib/theme';

// Refetch when the app returns to the foreground; polling pauses while it is in the background.
focusManager.setEventListener((handleFocus) => {
  if (Platform.OS === 'web') return;
  const sub = AppState.addEventListener('change', (st) => handleFocus(st === 'active'));
  return () => sub.remove();
});

const theme = {
  ...DarkTheme,
  colors: { ...DarkTheme.colors, background: C.bg, card: C.surface, text: C.text, border: C.border, primary: C.brand },
};

export default function RootLayout() {
  const [client] = useState(() => new QueryClient({ defaultOptions: { queries: { staleTime: 5_000, retry: 1 } } }));
  return (
    <SafeAreaProvider>
      <QueryClientProvider client={client}>
        <SessionProvider>
          <ThemeProvider value={theme}>
            <StatusBar style="light" />
            <RootStack />
          </ThemeProvider>
        </SessionProvider>
      </QueryClientProvider>
    </SafeAreaProvider>
  );
}

function RootStack() {
  const { ready, session, server, direct } = useSession();
  const signedIn = !!session;
  useLiveConnection(server, signedIn, direct);

  useEffect(() => {
    if (!signedIn) deviceFeed.reset();
  }, [signedIn]);

  if (!ready) {
    return (
      <View style={{ flex: 1, backgroundColor: C.bg, alignItems: 'center', justifyContent: 'center' }}>
        <ActivityIndicator color={C.brand} />
      </View>
    );
  }

  return (
    <Stack
      screenOptions={{
        headerStyle: { backgroundColor: C.surface },
        headerTintColor: C.text,
        headerTitleStyle: { fontWeight: '600' },
        contentStyle: { backgroundColor: C.bg },
      }}
    >
      <Stack.Protected guard={signedIn}>
        <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
        <Stack.Screen name="devices/[id]" options={{ title: 'Device' }} />
        <Stack.Screen name="setup/index" options={{ title: 'Device setup' }} />
        <Stack.Screen name="setup/form" options={{ title: 'Add device', presentation: 'modal' }} />
        <Stack.Screen name="settings" options={{ title: 'Account & system' }} />
        <Stack.Screen name="console" options={{ title: 'Device console' }} />
      </Stack.Protected>
      <Stack.Protected guard={!signedIn}>
        <Stack.Screen name="login" options={{ headerShown: false }} />
      </Stack.Protected>
    </Stack>
  );
}
