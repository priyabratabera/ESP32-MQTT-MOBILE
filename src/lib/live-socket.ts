import { useEffect } from 'react';
import { AppState } from 'react-native';
import { io, type Socket } from 'socket.io-client';
import { api } from './api';
import { startHub, stopHub } from './direct/hub';
import { deviceFeed, type LinkInfo } from './device-feed';

interface LiveMessage {
  connectionId: string;
  topic: string;
  payload: unknown;
  valid: boolean;
  receivedAt: string;
}

function apply(m: LiveMessage) {
  const at = Date.parse(m.receivedAt) || Date.now();
  if (m.valid) deviceFeed.ingest(m.topic, m.payload, at, m.connectionId);
  else deviceFeed.rejectRaw(m.topic, m.payload, at);
}

/**
 * Keeps one Socket.IO connection to the NestJS /live gateway while signed in and feeds the device
 * store. A fresh 60 s ticket is fetched (with the Bearer token) for every (re)connection attempt.
 * The socket is closed while the app is in the background and reopened when it returns.
 * In direct mode there is no gateway: the phone connects to the MQTT brokers itself (direct/hub.ts).
 */
export function useLiveConnection(server: string, enabled: boolean, direct = false) {
  useEffect(() => {
    if (!enabled || (!server && !direct)) return;
    let socket: Socket | null = null;

    const open = () => {
      if (direct) {
        startHub();
        return;
      }
      if (socket) return;
      deviceFeed.setSocket('connecting');
      socket = io(`${server}/live`, {
        transports: ['websocket'],
        auth: (cb) => {
          api<{ ticket: string }>('auth/socket-ticket', { method: 'POST' })
            .then((r) => cb({ token: r.ticket }))
            .catch(() => cb({ token: '' }));
        },
        reconnectionDelay: 1500,
        reconnectionDelayMax: 10000,
      });
      socket.on('connect', () => deviceFeed.setSocket('connected'));
      socket.on('disconnect', () => deviceFeed.setSocket('connecting'));
      socket.on('connect_error', (e) => deviceFeed.setSocket('error', e.message));
      socket.on('auth_error', () => deviceFeed.setSocket('error', 'Realtime authentication failed'));
      socket.on('snapshot', (s: { links: LinkInfo[]; messages: LiveMessage[] }) => {
        deviceFeed.setLinks(s.links);
        [...s.messages].sort((a, b) => a.receivedAt.localeCompare(b.receivedAt)).forEach(apply);
      });
      socket.on('mqtt:state', (l: LinkInfo) => deviceFeed.setLink(l));
      socket.on('mqtt:removed', (r: { connectionId: string }) => deviceFeed.removeLink(r.connectionId));
      socket.on('mqtt:message', apply);
    };

    const close = () => {
      if (direct) return stopHub();
      socket?.removeAllListeners();
      socket?.close();
      socket = null;
      deviceFeed.setSocket('idle');
    };

    // Commands go over REST so they are authenticated, validated and auditable server-side.
    deviceFeed.setCommandTransport({
      // Same routes as the web console: power → /devices/:id/on|off (TURN_ON / TURN_OFF), an LED → /devices/:id/leds/:led/on|off
      // ({"command":"LED"}), LED mode → /devices/:id/led-mode/:mode ({"command":"SET_MODE"}).
      // In direct mode api() answers these on the phone (direct/api.ts) and publishes to the broker itself.
      publish: async (deviceId, command) => {
        if (command.command === 'power') {
          await api(`devices/${encodeURIComponent(deviceId)}/${command.state === 'ON' ? 'on' : 'off'}`, { method: 'POST' });
          return;
        }
        const dev = encodeURIComponent(deviceId);
        if (command.command === 'led') {
          await api(`devices/${dev}/leds/${command.led}/${command.state === 'ON' ? 'on' : 'off'}`, { method: 'POST' });
          return;
        }
        await api(`devices/${dev}/led-mode/${command.mode.toLowerCase()}`, { method: 'POST' });
      },
    });

    if (AppState.currentState !== 'background') open();
    const sub = AppState.addEventListener('change', (s) => (s === 'active' ? open() : s === 'background' ? close() : undefined));

    return () => {
      sub.remove();
      deviceFeed.setCommandTransport(null);
      close();
    };
  }, [server, enabled, direct]);
}
