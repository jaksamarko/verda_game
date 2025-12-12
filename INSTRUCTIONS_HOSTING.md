# Host-Authoritative Multiplayer Plan (Temporary Single-Lobby)

Goal: first connecting client auto-becomes host; all others join same Socket.IO lobby. Host runs physics and authoritative state; non-hosts send inputs only and render received state. Later we can add lobby selection/creation.

## Roles
- Host client
  - Runs full physics simulation and game loop.
  - Accepts inputs from all clients (including self), applies them, and produces authoritative transforms.
  - Broadcasts state snapshots/updates at a fixed tick interval.
  - Handles join/leave and reassigns host if needed (future).
- Non-host clients
  - Send local input to host (throttle/brake/steer/reset).
  - Receive state and render; do not simulate physics beyond optional interpolation.

## Connection & Host Election (MVP)
- On first connection, if no host exists, mark this client as host (server tracks hostId in memory).
- All clients join a single default room/lobby (e.g., `default`).
- Server messages:
  - `welcome` -> { id, hostId }
  - `host-changed` -> { hostId }
  - `input` from clients -> relayed to host only.
  - `state` from host -> broadcast to all (including self optional).
- If host disconnects, simple behavior for now: server promotes next connected client (FIFO) or first in room as new host; notify via `host-changed`. No persistence across restarts.

## Message Flow
- Client (any): emits `input` with { id, seq, forward, right, brake, reset, timestamp }.
- Host: runs simulation, applies inputs per client, steps physics, emits `state` containing per-car transforms and optional velocities.
- Server: routes `input` messages to current host; routes `state` messages from host to everyone.

## Timing & Rates
- Host simulation tick: 60 Hz (physics). Network send: 10–20 Hz snapshots; optionally include per-client last processed input seq to aid interpolation.
- Clients interpolate/extrapolate lightly; prioritize smooth visuals over perfect determinism.

## Minimal Data Shapes (proposed)
- `state`: { cars: [{ id, position:[x,y,z], quaternion:[x,y,z,w] }] }
- `input`: { id, seq, forward, right, brake, reset }

## Responsibilities by Layer
- Server (Node + Socket.IO)
  - Track `hostId`, manage room membership, promote new host on join (if none) or on host disconnect.
  - Route `input` to host; forward `state` from host to all.
- Host client
  - Maintain physics world, vehicle controllers for all cars.
  - Spawn cars for new players, remove on disconnect.
  - Apply inputs by client id each tick.
  - Emit authoritative `state` snapshots.
- Non-host client
  - Maintain render-only meshes for remote cars.
  - Send inputs at fixed cadence or on change.
  - Apply received state with interpolation.

## Deferred/Future
- Named lobbies/rooms and explicit host selection.
- Persistence and reconnection logic.
- Input prediction/rollback for lower latency.
- Authentication/anti-cheat.

## Implementation Order (when coding)
1) Add server host tracking and routing (single lobby, first-join host, promote on host leave).
2) Add client awareness of host role; host simulates, others only send input.
3) Add input schema and state schema as above; update client networking.
4) Add graceful host handoff on disconnect (basic FIFO).
5) Optimize tick/send rates and interpolation.

## Quick, Low-Complexity Optimizations (bandwidth/latency)
- Send inputs at fixed small packets (e.g., 10–20 Hz) and coalesce changes only; avoid per-frame spam.
- Quantize positions/rotations before send (e.g., 2–3 decimal places) to shrink payloads.
- Use state deltas where possible (only changed cars) or throttle full snapshots to ~10–15 Hz.
- Interpolate on clients; never require exact tick alignment to mask jitter.
- Batch joins/leaves and initial state in a single message to cut round trips.
