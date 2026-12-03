import AsyncStorage from '@react-native-async-storage/async-storage';
import { useEffect, useState } from 'react';
import { Text } from 'react-native';
import RemoteRepl from '@/components/console/RemoteRepl';
import UsbConsole from '@/components/console/UsbConsole';
import Screen from '@/components/Screen';
import { Card, Segmented, s } from '@/components/ui';
import { useSession } from '@/lib/session';
import { C } from '@/lib/theme';

type Mode = 'wifi' | 'usb';
const MODE_KEY = 'so.consoleMode';

/** Run MicroPython instructions on the ESP32: over Wi-Fi (MQTT remote REPL) or a USB cable on the API host. */
export default function DeviceConsoleScreen() {
  const { session } = useSession();
  const [mode, setMode] = useState<Mode>('wifi');

  useEffect(() => {
    AsyncStorage.getItem(MODE_KEY)
      .then((m) => (m === 'wifi' || m === 'usb') && setMode(m))
      .catch(() => {});
  }, []);
  const choose = (m: Mode) => {
    setMode(m);
    AsyncStorage.setItem(MODE_KEY, m).catch(() => {});
  };

  const isAdmin = session?.user.role === 'admin';
  return (
    <Screen>
      <Text style={s.sub}>Run MicroPython instructions on the ESP32 and see the result.</Text>
      <Segmented
        value={mode}
        onChange={choose}
        options={[
          { value: 'wifi', label: 'Over Wi-Fi (MQTT)' },
          { value: 'usb', label: 'USB cable (mpremote)' },
        ]}
      />
      {!isAdmin ? (
        <Card style={{ padding: 20 }}>
          <Text style={{ fontSize: 14, color: C.muted }}>Only administrators can run code on devices.</Text>
        </Card>
      ) : mode === 'wifi' ? (
        <RemoteRepl />
      ) : (
        <UsbConsole />
      )}
    </Screen>
  );
}
