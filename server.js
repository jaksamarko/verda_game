const http = require('http');
require('dotenv').config();
const app = require('./app');
const { createSocketServer } = require('./socket');

const PORT = process.env.PORT || 3000;

const server = http.createServer(app);
createSocketServer(server);

server.listen(PORT, () => {
  console.log(`Three.js example server running at http://localhost:${PORT}`);
});
