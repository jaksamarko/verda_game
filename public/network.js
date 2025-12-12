import { io } from 'https://cdn.socket.io/4.7.5/socket.io.esm.min.js';

export function connectToServer({ onWelcome, onHostChanged, onState, onBatch, onSpawn, onDespawn, onInput }) {
  const socket = io();

  if (onWelcome) socket.on('welcome', onWelcome);
  if (onHostChanged) socket.on('host-changed', onHostChanged);
  if (onState) socket.on('state', onState);
  if (onBatch) socket.on('state-batch', onBatch);
  if (onSpawn) socket.on('spawn', onSpawn);
  if (onDespawn) socket.on('despawn', onDespawn);
  if (onInput) socket.on('input', onInput);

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
