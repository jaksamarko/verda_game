import { io } from 'https://cdn.socket.io/4.7.5/socket.io.esm.min.js';

export function connectToServer({ onWelcome, onState, onBatch, onSpawn, onDespawn }) {
  const socket = io();

  if (onWelcome) socket.on('welcome', onWelcome);
  if (onState) socket.on('state', onState);
  if (onBatch) socket.on('state-batch', onBatch);
  if (onSpawn) socket.on('spawn', onSpawn);
  if (onDespawn) socket.on('despawn', onDespawn);

  return socket;
}

export function sendState(socket, payload) {
  if (socket && socket.connected) {
    socket.emit('state', payload);
  }
}
