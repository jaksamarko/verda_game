const http = require('http');
const path = require('path');
const app = require('./app');
const { createSocketServer } = require('./socket');
const mapService = require('./maps');
const { createEnv } = require('./server-env');

const CLIENT_ENV_PATH = path.join(__dirname, 'public', 'env.json');
const env = createEnv({ clientEnvPath: CLIENT_ENV_PATH });
const PORT = env.number('PORT', 3000);

async function start() {
  await mapService.loadMapCatalog();
  const server = http.createServer(app);
  await createSocketServer(server, { mapService });
  server.listen(PORT, () => {
    console.log(`Three.js example server running at http://localhost:${PORT}`);
  });
}

start().catch((err) => {
  console.error('Failed to start server', err);
  process.exit(1);
});
