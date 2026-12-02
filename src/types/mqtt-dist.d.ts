// MQTT.js's pre-bundled browser build (includes its own Buffer/stream polyfills, and detects React
// Native to use the platform WebSocket). Same API and types as the main 'mqtt' entry.
declare module 'mqtt/dist/mqtt.esm' {
  export * from 'mqtt';
  export { default } from 'mqtt';
}
