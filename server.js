const http = require('http');
require('dotenv').config();
const app = require('./app');
const { createSocketServer } = require('./socket');
const mapService = require('./maps');

const PORT = process.env.PORT || 3000;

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
