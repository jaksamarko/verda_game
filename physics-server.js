const RAPIERPromise = import('@dimforge/rapier3d-compat');

function envNumber(name, fallback) {
  const raw = process.env[name];
  const num = raw !== undefined ? parseFloat(raw) : NaN;
  return Number.isFinite(num) ? num : fallback;
}

const VEHICLE_LINEAR_DAMPING = envNumber('VEHICLE_LINEAR_DAMPING', 0.5);
const VEHICLE_ANGULAR_DAMPING = envNumber('VEHICLE_ANGULAR_DAMPING', 0.5);
const VEHICLE_ENGINE_FORCE_MAX = envNumber('VEHICLE_ENGINE_FORCE_MAX', 30);
const VEHICLE_ENGINE_FORCE_STEP = envNumber('VEHICLE_ENGINE_FORCE_STEP', 1);

const PLAYER_SPAWN_X_OFFSET = envNumber('PLAYER_SPAWN_X', 0);
const PLAYER_SPAWN_Y = envNumber('PLAYER_SPAWN_Y', 1);
const PLAYER_SPAWN_Z = envNumber('PLAYER_SPAWN_Z', 0);

async function createPhysicsServer({ tickRate = 60, snapshotRate = 15, onSnapshot, mapService }) {
  const RAPIER = (await RAPIERPromise).default || (await RAPIERPromise);
  if (typeof RAPIER.init === 'function') {
    await RAPIER.init();
  }
  const gravity = new RAPIER.Vector3(0, -9.81, 0);
  const world = new RAPIER.World(gravity);

  // Increase solver quality a bit for more stable contact resolution.
  // Keep this conservative to avoid big perf hits.
  try {
    const ip = world.integrationParameters;
    if (ip) {
      if (typeof ip.numSolverIterations === 'number') ip.numSolverIterations = Math.max(ip.numSolverIterations, 8);
      if (typeof ip.numInternalPgsIterations === 'number') ip.numInternalPgsIterations = Math.max(ip.numInternalPgsIterations, 2);
      if (typeof ip.maxCcdSubsteps === 'number') ip.maxCcdSubsteps = Math.max(ip.maxCcdSubsteps, 2);
    }
  } catch (_) {}

  if (mapService && typeof mapService.applyColliders === 'function') {
    mapService.applyColliders(world, RAPIER);
  }

  // Static ground
  const groundBody = world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
  world.createCollider(
    RAPIER.ColliderDesc
      .cuboid(50, 0.01, 50)
      .setTranslation(0, -0.5, 0)
      .setFriction(1.5)
      .setRestitution(0.0),
    groundBody
  );

  const players = new Map();

  function createPlayer(id) {
    if (players.has(id)) return;
    const bodyDesc = RAPIER.RigidBodyDesc.dynamic()
      // Lower starting height so visuals line up closer to ground
      .setCanSleep(true)
      .setLinearDamping(VEHICLE_LINEAR_DAMPING)
      .setAngularDamping(VEHICLE_ANGULAR_DAMPING)
      .setAdditionalMass(10, true)
      // Helps prevent tunneling and improves contact reliability at speed.
      .setCcdEnabled(true)
      .setSoftCcdPrediction(0.5)
      // Per-body extra iterations for better stacking/contact stability.
      .setAdditionalSolverIterations(2);
    const chassis = world.createRigidBody(bodyDesc);
      // Initial spawn offset so the player doesn't start exactly at the origin.
      chassis.setTranslation({ x: PLAYER_SPAWN_X_OFFSET, y: PLAYER_SPAWN_Y, z: PLAYER_SPAWN_Z }, true);

    const collider = world.createCollider(
      // Avoid bouncy chassis contacts; rely on suspension/tires.
      RAPIER.ColliderDesc.cuboid(1, 0.5, 2).setRestitution(0.0).setFriction(1.2),
      chassis
    );

    const vehicleController = world.createVehicleController(chassis);
    const wheelDirection = { x: 0, y: -1, z: 0 };
    const wheelAxle = { x: -1, y: 0, z: 0 };
    // Shorter rest length and slightly smaller radius to pull the chassis down visually
    const suspensionRestLength = 0.45;
    const wheelRadius = 0.25;
    [
      { x: -1, y: 0, z: -1.5 },
      { x: 1, y: 0, z: -1.5 },
      { x: -1, y: 0, z: 1.5 },
      { x: 1, y: 0, z: 1.5 }
    ].forEach((pos, index) => {
      vehicleController.addWheel(pos, wheelDirection, wheelAxle, suspensionRestLength, wheelRadius);
      vehicleController.setWheelSuspensionStiffness(index, 24.0);
      vehicleController.setWheelFrictionSlip(index, 1000.0);
      vehicleController.setWheelSteering(index, pos.z < 0);
    });

    players.set(id, {
      chassis,
      collider,
      vehicleController,
      movement: createMovementState(),
      input: {
        forward: 0,
        right: 0,
        brake: 0,
        reset: false,
        seq: 0
      }
    });
  }

  function removePlayer(id) {
    const entry = players.get(id);
    if (!entry) return;
    world.removeRigidBody(entry.chassis);
    players.delete(id);
  }

  function updateInput(id, payload) {
    const entry = players.get(id);
    if (!entry || !payload) return;
    const input = entry.input;
    input.forward = clamp(payload.forward, -1, 1);
    input.right = clamp(payload.right, -1, 1);
    input.brake = clamp(payload.brake, 0, 1);
    input.reset = !!payload.reset;
    input.seq = typeof payload.seq === 'number' ? payload.seq : input.seq;
  }

  function step(dt) {
    players.forEach((entry) => {
      const { chassis, vehicleController, input, movement } = entry;
      if (input.reset) {
        chassis.setTranslation({ x: PLAYER_SPAWN_X_OFFSET, y: PLAYER_SPAWN_Y, z: PLAYER_SPAWN_Z }, true);
        chassis.setLinvel({ x: 0, y: 0, z: 0 }, true);
        chassis.setAngvel({ x: 0, y: 0, z: 0 }, true);
        movement.accelerateForce.value = 0;
        movement.brakeForce.value = 0;
        input.reset = false;
      }

      updateCarControl({ chassis, vehicleController, movement }, input);
      vehicleController.updateVehicle(dt);
    });

    world.step();
  }

  const dt = 1 / tickRate;
  const snapshotInterval = 1 / snapshotRate;
  let accumulator = 0;
  let lastTime = Date.now();

  function pump() {
    const now = Date.now();
    const elapsed = Math.min(100, now - lastTime) / 1000;
    lastTime = now;
    accumulator += elapsed;

    while (accumulator >= dt) {
      step(dt);
      accumulator -= dt;
    }

    emitSnapshot();
    setImmediate(pump);
  }

  let lastSnapshot = 0;
  function emitSnapshot() {
    const now = Date.now();
    const delta = now - lastSnapshot;
    if (delta < snapshotInterval * 1000) return;
    lastSnapshot = now;
    if (typeof onSnapshot !== 'function') return;
    const cars = Array.from(players.entries()).map(([id, entry]) => {
      const t = entry.chassis.translation();
      const r = entry.chassis.rotation();

      const wheels = [];
      const vc = entry.vehicleController;
      if (vc && typeof vc.numWheels === 'function') {
        const n = vc.numWheels();
        for (let i = 0; i < n; i += 1) {
          wheels.push({
            steering: vc.wheelSteering(i),
            rotation: vc.wheelRotation(i),
            suspensionLength: vc.wheelSuspensionLength(i)
          });
        }
      }
      return {
        id,
        position: [t.x, t.y, t.z],
        quaternion: [r.x, r.y, r.z, r.w],
        wheels,
        seq: entry.input.seq || 0,
        ts: now
      };
    });
    onSnapshot({ cars, ts: now });
  }

  function start() {
    lastTime = Date.now();
    lastSnapshot = 0;
    setImmediate(pump);
  }

  return {
    start,
    createPlayer,
    removePlayer,
    updateInput,
    getSnapshot: () => {
      const now = Date.now();
      const cars = Array.from(players.entries()).map(([id, entry]) => {
        const t = entry.chassis.translation();
        const r = entry.chassis.rotation();

        const wheels = [];
        const vc = entry.vehicleController;
        if (vc && typeof vc.numWheels === 'function') {
          const n = vc.numWheels();
          for (let i = 0; i < n; i += 1) {
            wheels.push({
              steering: vc.wheelSteering(i),
              rotation: vc.wheelRotation(i),
              suspensionLength: vc.wheelSuspensionLength(i)
            });
          }
        }

        return { id, position: [t.x, t.y, t.z], quaternion: [r.x, r.y, r.z, r.w], wheels, seq: entry.input.seq || 0, ts: now };
      });
      return { cars, ts: now };
    }
  };
}

function clamp(value, min, max) {
  return Math.min(Math.max(value ?? 0, min), max);
}

function createMovementState() {
  return {
    forward: 0,
    right: 0,
    brake: 0,
    reset: false,
    accelerateForce: { value: 0, min: -VEHICLE_ENGINE_FORCE_MAX, max: VEHICLE_ENGINE_FORCE_MAX, step: VEHICLE_ENGINE_FORCE_STEP },
    brakeForce: { value: 0, min: 0, max: 1, step: 0.05 }
  };
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function updateCarControl(vehicle, movementInput) {
  const { chassis, vehicleController, movement } = vehicle;
  if (!chassis || !vehicleController || !movement) return;

  const { forward, right, brake, reset } = movementInput;

  if (reset) {
    chassis.setTranslation({ x: PLAYER_SPAWN_X_OFFSET, y: PLAYER_SPAWN_Y, z: PLAYER_SPAWN_Z }, true);
    chassis.setRotation({ x: 0, y: 0, z: 0, w: 1 }, true);
    chassis.setLinvel({ x: 0, y: 0, z: 0 }, true);
    chassis.setAngvel({ x: 0, y: 0, z: 0 }, true);
    movement.accelerateForce.value = 0;
    movement.brakeForce.value = 0;
    return;
  }

  let accelerateForce = 0;

  if (forward < 0) {
    accelerateForce = movement.accelerateForce.value - movement.accelerateForce.step;
    if (accelerateForce < movement.accelerateForce.min) accelerateForce = movement.accelerateForce.min;
  } else if (forward > 0) {
    accelerateForce = movement.accelerateForce.value + movement.accelerateForce.step;
    if (accelerateForce > movement.accelerateForce.max) accelerateForce = movement.accelerateForce.max;
  }

  movement.accelerateForce.value = accelerateForce;

  let brakeForce = 0;
  if (brake > 0) {
    brakeForce = movement.brakeForce.value + movement.brakeForce.step;
    if (brakeForce > movement.brakeForce.max) brakeForce = movement.brakeForce.max;
  }
  movement.brakeForce.value = brakeForce;

  const engineForce = accelerateForce;
  [0, 1].forEach((i) => vehicleController.setWheelEngineForce(i, engineForce));

  const currentSteering = vehicleController.wheelSteering(0);
  const steerDirection = right;
  const steerAngle = Math.PI / 4;
  const steering = lerp(currentSteering, steerAngle * steerDirection, 0.25);

  [0, 1].forEach((i) => vehicleController.setWheelSteering(i, steering));

  const wheelBrake = brake * brakeForce;
  [0, 1, 2, 3].forEach((i) => vehicleController.setWheelBrake(i, wheelBrake));
}

module.exports = { createPhysicsServer };
