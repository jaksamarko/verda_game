const { Server } = require('socket.io');
const { createPhysicsServer } = require('./physics-server');
const path = require('path');
const { createEnv } = require('./server-env');

const CLIENT_ENV_PATH = path.join(__dirname, 'public', 'env.json');
const env = createEnv({ clientEnvPath: CLIENT_ENV_PATH });

const CLIENT_IDLE_MS = Math.max(Math.trunc(env.number('SOCKET_IDLE_MS', 5000)) || 0, 0);
const TICK_RATE = Math.max(Math.trunc(env.number('PHYSICS_TICK_HZ', 60)) || 0, 1);
const SNAPSHOT_RATE = Math.max(Math.trunc(env.number('PHYSICS_SNAPSHOT_HZ', 15)) || 0, 1);

async function createSocketServer(httpServer, { mapService } = {}) {
  const io = new Server(httpServer, {
    cors: { origin: '*' },
    pingInterval: 25000,
    pingTimeout: 90000
  });

  const physics = await createPhysicsServer({
    tickRate: TICK_RATE,
    snapshotRate: SNAPSHOT_RATE,
    onSnapshot: (snapshot) => {
      io.emit('state', snapshot);
    },
    mapService
  });

  physics.start();

  io.on('connection', (socket) => {
    const clientId = socket.id;
    let closed = false;
    let idleTimer = null;

    const touch = () => {
      if (!CLIENT_IDLE_MS) return;
      clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        socket.disconnect(true);
      }, CLIENT_IDLE_MS);
    };

    const cleanupClient = () => {
      if (closed) return;
      closed = true;
      clearTimeout(idleTimer);
      socket.broadcast.emit('despawn', { id: clientId });
      physics.removePlayer(clientId);
    };

    console.log(`[socket] connect ${clientId}`);

    physics.createPlayer(clientId);

    const snapshot = physics.getSnapshot();
    if (snapshot && snapshot.cars?.length) {
      socket.emit('state-batch', snapshot);
    }

    socket.emit('welcome', { id: clientId });

    // Share server-side tuning values so client debug helpers match physics.
    if (physics && physics.tuning) {
      socket.emit('vehicle-tuning', physics.tuning);
    }

    const mapPayload = mapService?.getClientMapPayload();
    if (mapPayload) {
      socket.emit('map-data', mapPayload);
    }
    socket.broadcast.emit('spawn', { id: clientId });

    touch();

    socket.on('input', (payload) => {
      touch();
      if (!payload) return;
      physics.updateInput(clientId, payload);
    });

    socket.on('state', (payload) => {
      touch();
      // ignore client state; server is authoritative
    });

    socket.on('client-exit', () => {
      touch();
      cleanupClient();
    });

    socket.on('ping-check', (timestamp) => {
      touch();
      socket.emit('ping-ack', timestamp);
    });

    socket.on('disconnect', () => {
      cleanupClient();
      console.log(`[socket] disconnect ${clientId}`);
    });
  });

  return io;
}

module.exports = { createSocketServer };
