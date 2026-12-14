# SensorOps Mobile

A React Native (Expo) app for the SensorOps ESP32 platform. It is the mobile version of the web console in `../esp32-dashboard/frontend` and talks to the same NestJS API (`../esp32-dashboard/backend`). The backend needs no changes.

| | |
|---|---|
| Framework | Expo SDK 58 · React Native 0.88 · React 19 · TypeScript |
| Navigation | Expo Router (file-based, `src/app/`) |
| Data | TanStack Query (REST polling) · Zustand device store · Socket.IO `/live` · MQTT.js (direct mode) |
| Charts | Hand-drawn with `react-native-svg` (area charts, sparklines, arc gauges) |
| Storage | `expo-secure-store` (session token) · AsyncStorage (server address, remembered username) |

## Screens

| Tab / screen | Web equivalent | Notes |
|---|---|---|
| **Login** | `/login` | Adds an **API server** field (e.g. `http://192.168.1.20:4000`), because `localhost` on a phone means the phone itself. |
| **Live** | `/dashboard` | Device hero with power control, location, temperature/humidity gauges and trends, comfort, LED controls (manual, Auto chase, Sensor mode), sensor benchmarks, link health, message stream. Device chips switch between devices. |
| **Devices** → detail | `/dashboard/devices` | Search, status and zone filters, CSV export through the share sheet, and a detail screen with metric/range charts. |
| **Alerts** | `/dashboard/alerts` | Counts, Open/History views, severity filter, acknowledge. Tab badge shows open alerts. |
| **Analytics** | `/dashboard/analytics` | Four metric charts (touch to read values), device filter, live ingest stream. |
| **More** → Device setup | `/dashboard/setup` | MQTT connections: enable/disable, edit, remove, ID-mismatch fix, plus the full add/edit form with **Test connection**. |
| **More** → Account & system | `/dashboard/settings` | Profile, platform health, alert thresholds, ingest API example. |

## Running it

Prerequisites: Node 20+, the backend running (see `../esp32-dashboard/README.md`), and either the **Expo Go** app on a phone or Xcode / Android Studio for a simulator or development build.

```bash
npm install
npx expo start          # scan the QR code with Expo Go, or press i / a for a simulator
```

On the login screen, enter the API's address **as the phone sees it**: your computer's LAN IP and the API port, e.g. `http://192.168.1.20:4000`. The phone and the computer must be on the same network. Then sign in with your SensorOps account.

### Direct MQTT mode (no server or database)

Turn on **Direct MQTT mode (no database)** on the login screen and tap **Continue in direct mode**. The app then never contacts the SensorOps API or PostgreSQL: the phone connects **straight to your MQTT broker(s)** and does on the device what the server normally does.

| | Normal mode | Direct MQTT mode |
|---|---|---|
| Broker connection | NestJS server (MQTT.js) | The phone (MQTT.js, `src/lib/direct/hub.ts`) |
| Device and broker settings | PostgreSQL | Phone storage; broker passwords in the Keychain/Keystore |
| Live data | Socket.IO `/live` from the server | Directly from the broker subscription |
| LED / power commands | `POST /mqtt/commands` → server publishes | Phone publishes `{ "device_id": …, …command }` to the command topic (same JSON as the server) |
| Readings, charts, alerts | PostgreSQL + server alert rules | Recorded on the phone while the app is open (last ~3,000 samples per device), same alert thresholds |

Set up devices in **More → Device setup**. "Test connection" connects from the phone itself.

**Broker protocols in direct mode:**
- `ws://` and `wss://` (MQTT over WebSocket) work everywhere, including Expo Go.
- `mqtt://` and `mqtts://` need a native TCP/TLS socket (`react-native-tcp-socket`). That's included in an installed build of the app (`npx expo run:android`, or an EAS build) but **not in Expo Go**. The setup form warns when it's unavailable.
- Custom CA certificates can't be used from the phone. The broker certificate must be publicly trusted (e.g. Let's Encrypt), or turn off "SSL Secure" for a self-signed broker.
- `react-native-tcp-socket` is flagged by `expo-doctor` as untested on React Native's New Architecture. Test `mqtt://` / `mqtts://` on a real device build before relying on it.

Data is only recorded while the app is open and connected; the phone doesn't receive messages in the background. **More → Leave direct mode** closes the broker connections; devices and readings stay saved on the phone for next time.

Every native module this app uses ships in Expo Go, so no custom build is needed for development. For a standalone build use EAS (`npx eas-cli@latest build`) or `npx expo run:ios|android`.

### Checks

```bash
npm run typecheck       # tsc --noEmit
npm run lint            # expo lint
npx expo-doctor
```

## How it differs from the web console

- **Auth.** The web console keeps the JWT in an httpOnly cookie behind a Next.js proxy (`/api/proxy/*`). A native app has no such proxy, so it calls `/api/v1/*` directly with `Authorization: Bearer <token>`. The token is stored in the iOS Keychain / Android Keystore through `expo-secure-store`. Any `401`, or the token's expiry time passing, signs the user out.
- **Realtime.** Same Socket.IO `/live` gateway and 60-second socket ticket, requested with the Bearer token from `POST /auth/socket-ticket`. The socket closes when the app goes to the background and reconnects when it returns. Polling also pauses in the background.
- **CORS.** It doesn't apply to native apps, so `CORS_ORIGIN` on the backend doesn't need changing.
- **Shared code.** `src/lib/types.ts`, `format.ts`, `palette.ts` and `device-feed.ts` are copied from the web frontend (`device-feed.ts` gains a `reset()` for sign-out). Keep them in sync when the API changes.
- **Not ported.** The decorative login scenes (sky, moon, network graph), the 3D country globe, and the "Classic" live layout. These are desktop visuals that don't fit a phone screen.

## Production notes

- `app.json` allows plain `http` (iOS `NSAllowsArbitraryLoads`, Android `usesCleartextTraffic`) so the app can reach an API on your LAN during development. For production, serve the API over HTTPS and remove those settings.
- Change `ios.bundleIdentifier` / `android.package` (`com.sensorops.mobile`) to identifiers you own before publishing.

## Project layout

```
src/
├── app/                      Expo Router screens
│   ├── _layout.tsx           providers, auth guard (Stack.Protected), live socket / direct MQTT
│   ├── login.tsx
│   ├── (tabs)/               Live · Devices · Alerts · Analytics · More
│   ├── devices/[id].tsx      device detail
│   ├── setup/index.tsx       MQTT connections
│   ├── setup/form.tsx        add / edit connection
│   └── settings.tsx
├── components/               UI primitives, SVG charts/gauges, AlertList, IdMismatch
└── lib/                      api client, session, live socket, device store, theme
    └── direct/               direct MQTT mode: transport, connection hub, on-device store, local API
```
