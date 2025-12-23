const RAPIERPromise = import('@dimforge/rapier3d-compat');

const path = require('path');
const { loadPhysicsConfig } = require('./physics-config');
const { clamp, createMovementState, updateCarControl } = require('./vehicle-control');
const {
  readWheelConnectionPointsFromModel: readWheelConnectionPointsFromModelImpl
} = require('./vehicle-wheels-from-model');

const CAR_MODEL_PATH = path.join(__dirname, 'public', 'assets', 'cars', 'suv.glb');

const {
  VEHICLE_LINEAR_DAMPING,
  VEHICLE_ANGULAR_DAMPING,
  VEHICLE_ENGINE_FORCE_MAX,
  VEHICLE_ENGINE_FORCE_STEP,

  STEER_ANGLE_MAX,
  STEER_SPEED_REDUCTION,
  STEER_MIN_FACTOR,

  WHEEL_SUSPENSION_REST_LENGTH,
  WHEEL_RADIUS,
  WHEEL_CONNECTION_Y,
  WHEEL_SUSPENSION_STIFFNESS,
  WHEEL_MAX_SUSPENSION_TRAVEL,

  AUTO_WHEELS_FROM_MODEL,
  DEBUG_LOG_WHEELS,

  INVERT_STEERING,

  PLAYER_SPAWN_X_OFFSET,
  PLAYER_SPAWN_Y,
  PLAYER_SPAWN_Z
} = loadPhysicsConfig();

async function readWheelConnectionPointsFromModel({ modelPath, suspensionRestLength }) {
  return readWheelConnectionPointsFromModelImpl({
    modelPath,
    suspensionRestLength,
    debugLogWheels: DEBUG_LOG_WHEELS
  });
}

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

  let wheelConnectionPointsCs = [
    { x: -1, y: WHEEL_CONNECTION_Y, z: -1.5 },
    { x: 1, y: WHEEL_CONNECTION_Y, z: -1.5 },
    { x: -1, y: WHEEL_CONNECTION_Y, z: 1.5 },
    { x: 1, y: WHEEL_CONNECTION_Y, z: 1.5 }
  ];

  let wheelPointsSource = 'defaults';
  if (AUTO_WHEELS_FROM_MODEL) {
    const fromModel = await readWheelConnectionPointsFromModel({
      modelPath: CAR_MODEL_PATH,
      suspensionRestLength: WHEEL_SUSPENSION_REST_LENGTH
    });
    if (fromModel) {
      wheelConnectionPointsCs = fromModel;
      wheelPointsSource = 'model';
    } else {
      console.warn(
        '[physics-server] AUTO_WHEELS_FROM_MODEL enabled but wheel extraction returned null. ' +
          'Using defaults. Set DEBUG_LOG_WHEELS=true to see candidate nodes.'
      );
    }
  }

  if (DEBUG_LOG_WHEELS || AUTO_WHEELS_FROM_MODEL) {
    console.log('[physics-server] wheel connection points source:', wheelPointsSource);
    console.log('[physics-server] wheel connection points (FL,FR,RL,RR):', wheelConnectionPointsCs);
  }

  const tuning = {
    wheelSuspensionRestLength: WHEEL_SUSPENSION_REST_LENGTH,
    wheelRadius: WHEEL_RADIUS,
    wheelConnectionY: WHEEL_CONNECTION_Y,
    wheelSuspensionStiffness: WHEEL_SUSPENSION_STIFFNESS,
    wheelMaxSuspensionTravel: WHEEL_MAX_SUSPENSION_TRAVEL,
    wheelConnectionPointsCs,
    chassisHalfExtents: [1, 0.5, 2]
  };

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
    const suspensionRestLength = Math.max(0, WHEEL_SUSPENSION_REST_LENGTH);
    const wheelRadius = Math.max(0.05, WHEEL_RADIUS);
    [
      wheelConnectionPointsCs[0],
      wheelConnectionPointsCs[1],
      wheelConnectionPointsCs[2],
      wheelConnectionPointsCs[3]
    ].forEach((pos, index) => {
      vehicleController.addWheel(pos, wheelDirection, wheelAxle, suspensionRestLength, wheelRadius);
      vehicleController.setWheelSuspensionStiffness(index, WHEEL_SUSPENSION_STIFFNESS);
      vehicleController.setWheelMaxSuspensionTravel(index, WHEEL_MAX_SUSPENSION_TRAVEL);
      vehicleController.setWheelFrictionSlip(index, 1000.0);
      // Steering angle is controlled in updateCarControl(). Initialize all wheels to 0.
      vehicleController.setWheelSteering(index, 0.0);
    });

    players.set(id, {
      chassis,
      collider,
      vehicleController,
      movement: createMovementState({ engineForceMax: VEHICLE_ENGINE_FORCE_MAX, engineForceStep: VEHICLE_ENGINE_FORCE_STEP }),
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
      const didReset = !!input.reset;

      updateCarControl(
        { chassis, vehicleController, movement },
        input,
        {
          spawn: { x: PLAYER_SPAWN_X_OFFSET, y: PLAYER_SPAWN_Y, z: PLAYER_SPAWN_Z },
          // More speed: AWD by default.
          engineWheelIndices: [0, 1, 2, 3],
          // Steering: front wheels only.
          steerWheelIndices: [0, 1],
          brakeWheelIndices: [0, 1, 2, 3],
          invertSteering: INVERT_STEERING,
          steerAngle: STEER_ANGLE_MAX,
          steerSpeedFactor: STEER_SPEED_REDUCTION,
          steerMinFactor: STEER_MIN_FACTOR
        }
      );

      // Reset is handled inside updateCarControl(). Clear the one-shot flag and
      // also clear any held inputs so we don't immediately re-apply forces.
      if (didReset) {
        input.reset = false;
        input.forward = 0;
        input.right = 0;
        input.brake = 0;
      }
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
    tuning,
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

module.exports = { createPhysicsServer };
