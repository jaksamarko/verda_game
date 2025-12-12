import * as THREE from 'three';
import { setupScene } from './scene.js';
import { initPhysics, createCar, updateWheels, removeVehicle } from './physics.js';
import { createMovementState, bindInput } from './input.js';
import { connectToServer, sendState, sendInput } from './network.js';
import { createRemoteManager } from './remote.js';

const STATE_SEND_INTERVAL_MS = 80;
const INPUT_SEND_INTERVAL_MS = 70;

let camera;
let scene;
let renderer;
let stats;
let physics;
let physicsHelper;
let controls;
let socket;
let clientId;
let hostId;
let isHost = false;
let remoteManager;
let unbindInput;
let localInput;
let lastStateSync = 0;
let lastInputSync = 0;
let lastFrameTime = performance.now();
let latestSnapshot = null;
let exitSent = false;

const vehicles = new Map(); // id -> { car, chassis, vehicleController, wheels, movement }

init();

async function init() {
  ({ scene, camera, renderer, controls, stats } = setupScene());
  remoteManager = createRemoteManager(scene);

  localInput = createMovementState();
  unbindInput = bindInput(localInput);

  connectNetwork();
  window.addEventListener('resize', onWindowResize);
  renderer.setAnimationLoop(animate);
  onWindowResize();
}

async function ensureHostSetup() {
  if (physics) return;
  ({ physics, physicsHelper } = await initPhysics(scene));
}

function createVehicleForClient(id) {
  if (!physics) return null;
  if (vehicles.has(id)) return vehicles.get(id);
  const vehicle = createCar({ physics, scene });
  vehicle.movement = createMovementState();
  vehicles.set(id, vehicle);
  return vehicle;
}

function removeVehicleForClient(id) {
  const vehicle = vehicles.get(id);
  if (!vehicle) return;
  removeVehicle(physics, scene, vehicle);
  vehicles.delete(id);
}

function onWindowResize() {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
}

function animate() {
  const now = performance.now();
  const dt = Math.min(0.05, (now - lastFrameTime) / 1000);
  lastFrameTime = now;

  if (isHost && physics) {
    vehicles.forEach((vehicle, id) => {
      const movement = id === clientId ? localInput : vehicle.movement;
      updateCarControl(vehicle, movement);
      vehicle.vehicleController.updateVehicle(1 / 60);
      updateWheels(vehicle.vehicleController, vehicle.wheels);
    });

    if (physicsHelper) physicsHelper.update();

    if (socket && socket.connected && now - lastStateSync > STATE_SEND_INTERVAL_MS) {
      const cars = Array.from(vehicles.entries()).map(([id, vehicle]) => ({
        id,
        position: vehicle.car.position.toArray(),
        quaternion: vehicle.car.quaternion.toArray()
      }));
      sendState(socket, { cars });
      lastStateSync = now;
    }
  } else {
    if (socket && socket.connected && now - lastInputSync > INPUT_SEND_INTERVAL_MS) {
      sendInput(socket, {
        forward: localInput.forward,
        right: localInput.right,
        brake: localInput.brake,
        reset: localInput.reset
      });
      lastInputSync = now;
    }
  }

  const follow = isHost
    ? vehicles.get(clientId)?.car
    : remoteManager.getMesh(clientId);
  if (controls && follow) {
    controls.target.copy(follow.position);
    controls.update();
  }

  if (!isHost) {
    remoteManager.update(dt);
  }

  renderer.render(scene, camera);
  stats.update();
}

function connectNetwork() {
  socket = connectToServer({
    onWelcome: handleWelcome,
    onHostChanged: handleHostChanged,
    onState: handleRemoteState,
    onBatch: handleRemoteBatch,
    onSpawn: handleRemoteSpawn,
    onDespawn: handleRemoteDespawn,
    onInput: handleIncomingInput
  });
}

async function handleWelcome({ id, hostId: incomingHost }) {
  clientId = id;
  hostId = incomingHost;
  await updateHostStatus();
}

async function handleHostChanged({ hostId: newHost }) {
  hostId = newHost;
  await updateHostStatus();
}

async function updateHostStatus() {
  const previousHost = isHost;
  isHost = hostId === clientId;

  if (isHost) {
    await ensureHostSetup();
    createVehicleForClient(clientId);
    if (latestSnapshot && Array.isArray(latestSnapshot.cars)) {
      latestSnapshot.cars.forEach((carState) => {
        if (!carState.id) return;
        const v = createVehicleForClient(carState.id);
        if (v) applyStateToVehicle(v, carState);
      });
    }
  } else if (previousHost && !isHost) {
    // Drop local physics vehicles when stepping down from host
    Array.from(vehicles.keys()).forEach((id) => removeVehicleForClient(id));
  }
}

function handleRemoteState(payload) {
  latestSnapshot = payload;
  if (isHost) {
    applySnapshotToVehicles(payload);
    return;
  }
  remoteManager.handleStateSnapshot(payload);
}
function handleRemoteBatch(payload) {
  latestSnapshot = payload;
  if (isHost) {
    applySnapshotToVehicles(payload);
    return;
  }
  remoteManager.handleStateSnapshot(payload);
}

function handleRemoteSpawn({ id }) {
  if (isHost) {
    if (id && id !== clientId) createVehicleForClient(id);
  } else {
    if (id !== clientId) remoteManager.handleRemoteSpawn({ id });
  }
}

function handleRemoteDespawn({ id }) {
  if (!id) return;
  if (isHost) {
    removeVehicleForClient(id);
  }
  remoteManager.handleRemoteDespawn({ id });
}

function handleIncomingInput(payload) {
  if (!isHost || !payload || !payload.id) return;
  const vehicle = createVehicleForClient(payload.id);
  if (!vehicle) return;
  vehicle.movement.forward = payload.forward ?? 0;
  vehicle.movement.right = payload.right ?? 0;
  vehicle.movement.brake = payload.brake ?? 0;
  vehicle.movement.reset = !!payload.reset;
}

function updateCarControl(vehicle, movement) {
  const { chassis } = vehicle;
  if (!chassis || !movement) return;

  if (movement.reset) {
    chassis.setTranslation(new physics.RAPIER.Vector3(0, 1, 0), true);
    chassis.setRotation(new physics.RAPIER.Quaternion(0, 0, 0, 1), true);
    chassis.setLinvel(new physics.RAPIER.Vector3(0, 0, 0), true);
    chassis.setAngvel(new physics.RAPIER.Vector3(0, 0, 0), true);
    movement.accelerateForce.value = 0;
    movement.brakeForce.value = 0;
    return;
  }

  let accelerateForce = 0;

  if (movement.forward < 0) {
    accelerateForce = movement.accelerateForce.value - movement.accelerateForce.step;
    if (accelerateForce < movement.accelerateForce.min) accelerateForce = movement.accelerateForce.min;
  } else if (movement.forward > 0) {
    accelerateForce = movement.accelerateForce.value + movement.accelerateForce.step;
    if (accelerateForce > movement.accelerateForce.max) accelerateForce = movement.accelerateForce.max;
  } else {
    if (chassis.isSleeping()) chassis.wakeUp();
  }

  movement.accelerateForce.value = accelerateForce;

  let brakeForce = 0;
  if (movement.brake > 0) {
    brakeForce = movement.brakeForce.value + movement.brakeForce.step;
    if (brakeForce > movement.brakeForce.max) brakeForce = movement.brakeForce.max;
  }
  movement.brakeForce.value = brakeForce;

  const engineForce = accelerateForce;
  vehicle.vehicleController.setWheelEngineForce(0, engineForce);
  vehicle.vehicleController.setWheelEngineForce(1, engineForce);

  const currentSteering = vehicle.vehicleController.wheelSteering(0);
  const steerDirection = movement.right;
  const steerAngle = Math.PI / 4;
  const steering = THREE.MathUtils.lerp(currentSteering, steerAngle * steerDirection, 0.25);

  vehicle.vehicleController.setWheelSteering(0, steering);
  vehicle.vehicleController.setWheelSteering(1, steering);

  const wheelBrake = movement.brake * brakeForce;
  vehicle.vehicleController.setWheelBrake(0, wheelBrake);
  vehicle.vehicleController.setWheelBrake(1, wheelBrake);
  vehicle.vehicleController.setWheelBrake(2, wheelBrake);
  vehicle.vehicleController.setWheelBrake(3, wheelBrake);
}

function applyStateToVehicle(vehicle, state) {
  if (!state) return;
  if (Array.isArray(state.position) && state.position.length === 3) {
    vehicle.car.position.fromArray(state.position);
    vehicle.chassis.setTranslation(new physics.RAPIER.Vector3(...state.position), true);
  }
  if (Array.isArray(state.quaternion) && state.quaternion.length === 4) {
    vehicle.car.quaternion.fromArray(state.quaternion);
    vehicle.chassis.setRotation(new physics.RAPIER.Quaternion(...state.quaternion), true);
  }
}

function applySnapshotToVehicles(snapshot) {
  if (!snapshot || !Array.isArray(snapshot.cars)) return;
  snapshot.cars.forEach((carState) => {
    if (!carState.id) return;
    const v = createVehicleForClient(carState.id);
    if (v) applyStateToVehicle(v, carState);
  });
}

window.addEventListener('beforeunload', () => {
  handlePageExit();
});
window.addEventListener('pagehide', handlePageExit);

function handlePageExit() {
  if (exitSent) return;
  exitSent = true;
  if (socket && socket.connected) {
    try {
      socket.emit('client-exit');
    } catch (_) {}
  }
  if (unbindInput) unbindInput();
}
