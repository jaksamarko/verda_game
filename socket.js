const { Server } = require('socket.io');

function createSocketServer(httpServer) {
  const io = new Server(httpServer, {
    cors: { origin: '*' },
    pingInterval: 25000,
    pingTimeout: 90000
  });

  let hostId = null;
  const lastState = new Map();

  const getHostSocket = () => hostId ? io.sockets.sockets.get(hostId) : null;

  const emitStateBatch = (targetSocket) => {
    if (!targetSocket) return;
    if (lastState.size === 0) return;
    const cars = Array.from(lastState.entries()).map(([id, state]) => ({ id, ...state }));
    targetSocket.emit('state-batch', { cars });
  };

  const promoteNewHost = () => {
    const next = io.sockets.sockets.values().next();
    if (!next.done && next.value) {
      hostId = next.value.id;
      io.emit('host-changed', { hostId });
      emitStateBatch(next.value);
    } else {
      hostId = null;
    }
  };

  io.on('connection', (socket) => {
    const clientId = socket.id;
    let closed = false;

    const cleanupClient = () => {
      if (closed) return;
      closed = true;
      lastState.delete(clientId);
      socket.broadcast.emit('despawn', { id: clientId });

      if (clientId === hostId) {
        promoteNewHost();
      }
    };

    if (!hostId) {
      hostId = clientId;
      io.emit('host-changed', { hostId });
    }

    emitStateBatch(socket);

    socket.emit('welcome', { id: clientId, hostId });
    socket.broadcast.emit('spawn', { id: clientId });

    socket.on('input', (payload) => {
      if (!payload) return;
      const hostSocket = getHostSocket();
      if (hostSocket) {
        hostSocket.emit('input', { id: clientId, ...payload });
      }
    });

    socket.on('state', (payload) => {
      if (!payload || clientId !== hostId) return;
      if (Array.isArray(payload.cars)) {
        lastState.clear();
        payload.cars.forEach((car) => {
          if (car && car.id) lastState.set(car.id, { position: car.position, quaternion: car.quaternion });
        });
      }
      socket.broadcast.emit('state', payload);
    });

    socket.on('client-exit', () => cleanupClient());

    socket.on('disconnect', () => {
      cleanupClient();
    });
  });

  return io;
}

module.exports = { createSocketServer };
