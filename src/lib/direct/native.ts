/**
 * Registers the React Native backends for direct mode:
 * - AsyncStorage for connections, readings and alerts; SecureStore (Keychain/Keystore) for broker passwords
 * - react-native-tcp-socket for mqtt:// and mqtts://, when the native module is in this build
 *   (installed app builds have it; Expo Go doesn't, so only ws:// and wss:// work there)
 */

import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import { NativeModules } from 'react-native';
import { setStorage } from './store';
import { setTcpFactory } from './transport';

setStorage(
  { getItem: (k) => AsyncStorage.getItem(k), setItem: (k, v) => AsyncStorage.setItem(k, v), removeItem: (k) => AsyncStorage.removeItem(k) },
  { getItem: (k) => SecureStore.getItemAsync(k), setItem: (k, v) => SecureStore.setItemAsync(k, v), removeItem: (k) => SecureStore.deleteItemAsync(k) },
);

if (NativeModules.TcpSockets) {
  // Loaded lazily: importing it where the native module is missing would fail at startup.
  // The package is CommonJS (`module.exports = { connect, ... }`) with no `default` export,
  // so accept either shape.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const mod = require('react-native-tcp-socket');
  const TcpSocket = (mod?.default ?? mod) as typeof import('react-native-tcp-socket').default;
  if (typeof TcpSocket?.connect === 'function' && typeof TcpSocket?.connectTLS === 'function') {
    setTcpFactory((o, onConnect) =>
      o.tls
        ? // TLS must go through connectTLS(): the native side only encrypts sockets registered via
          // startTLS before connecting. A plain connect() with `tls: true` silently stays unencrypted,
          // so an mqtts:// broker never answers (seen as "connack timeout").
          // `rejectUnauthorized: false` makes the native side accept self-signed certificates.
          TcpSocket.connectTLS({ host: o.host, port: o.port, connectTimeout: o.timeoutMs, ...({ rejectUnauthorized: o.rejectUnauthorized } as object) }, onConnect)
        : TcpSocket.connect({ host: o.host, port: o.port, connectTimeout: o.timeoutMs }, onConnect),
    );
  }
}
