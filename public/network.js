import { io } from 'https://cdn.socket.io/4.7.5/socket.io.esm.min.js';

/**
 * Creates a Socket.IO client connection and wires standard handlers.
 *
 * The server emits:
 * - `welcome` (initial client id)
 * - `state` / `state-batch`
 * - `spawn` / `despawn`
 * - `map-data`
 */
export function connectToServer(handlers = {}) {
  const socket = io();

  const mapping = {
    welcome: handlers.onWelcome,
    'host-changed': handlers.onHostChanged,
    state: handlers.onState,
    'state-batch': handlers.onBatch,
    spawn: handlers.onSpawn,
    despawn: handlers.onDespawn,
    'map-data': handlers.onMapData,
    'vehicle-tuning': handlers.onVehicleTuning,
    input: handlers.onInput
  };

  Object.entries(mapping).forEach(([event, fn]) => {
    if (typeof fn === 'function') socket.on(event, fn);
  });

  return socket;
}

export function sendState(socket, payload) {
  if (socket && socket.connected) {
    socket.emit('state', payload);
  }
}

export function sendInput(socket, payload) {
  if (socket && socket.connected) {
    socket.emit('input', payload);
  }
}
