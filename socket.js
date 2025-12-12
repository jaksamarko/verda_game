const { Server } = require('socket.io');

function createSocketServer(httpServer) {
  const io = new Server(httpServer, {
    cors: { origin: '*' }
  });

  // Track latest known states per client so newcomers can catch up
  const clientStates = new Map();

  io.on('connection', (socket) => {
    const clientId = socket.id;

    // Send the new client its id and existing states
    if (clientStates.size > 0) {
      const existing = Array.from(clientStates.entries()).map(([id, state]) => ({ id, ...state }));
      socket.emit('state-batch', existing);
    }

    socket.emit('welcome', { id: clientId });
    socket.broadcast.emit('spawn', { id: clientId });

    socket.on('state', (payload) => {
      if (!payload) return;
      clientStates.set(clientId, payload);
      socket.broadcast.emit('state', { id: clientId, ...payload });
    });

    socket.on('disconnect', () => {
      clientStates.delete(clientId);
      socket.broadcast.emit('despawn', { id: clientId });
    });
  });

  return io;
}

module.exports = { createSocketServer };
