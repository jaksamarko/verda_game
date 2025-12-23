# Three.js Rapier Vehicle Controller (Local Copy)

Minimal Node.js static server hosting the Three.js example **physics_rapier_vehicle_controller** with lightweight Socket.IO syncing so each browser tab/client is a car.

## Requirements
- Node.js 18+
- npm

## Setup
1. Install dependencies:
   ```bash
   npm install
   ```
2. Start the server (production mode):
   ```bash
   npm start
   ```
3. Start with hot-reload during development:
    ```bash
    npm run dev
    ```
4. Open http://localhost:3000 in your browser (open multiple tabs to see remote cars).

Optional:
- Edit `public/env.json` (or start from `public/env-example.json`) to change server port and tuning.

## Controls
- `W` / `ArrowUp`: Accelerate forward
- `S` / `ArrowDown`: Reverse
- `A` / `ArrowLeft`: Steer left
- `D` / `ArrowRight`: Steer right
- `Space`: Brake
- `R`: Reset car position

## Notes
- Uses CDN imports for three.js, addons, and Socket.IO client; no bundling needed.
- Rapier physics is pulled via the built-in helper in `three/addons/physics/RapierPhysics.js`.
- Socket.IO mirrors each client's car pose to others; physics runs locally per client.
- Static assets are served from `/public` by a minimal Express + Socket.IO server.
- Scene/physics/input/network logic is split across modules for readability (see public/scene.js, physics.js, input.js, remote.js, network.js).
