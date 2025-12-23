import * as THREE from 'three';
import { setupScene } from './scene.js';
import { createMovementState, bindInput } from './input.js';
import { connectToServer, sendInput } from './network.js';
import { createRemoteManager } from './remote.js';
import { createMapManager } from './mapManager.js';
import { loadEnv } from './env.js';

const INPUT_SEND_INTERVAL_MS = 70;
const CAMERA_DISTANCE = 8;
const CAMERA_HEIGHT = 3;
const CAMERA_LERP_STRENGTH = 6;
const PING_INTERVAL_MS = 2000;

let camera;
let scene;
let renderer;
let stats;
let controls;
let socket;
let clientId;
let remoteManager;
let mapManager;
let unbindInput;
let localInput;
let lastInputSync = 0;
let lastFrameTime = performance.now();
let latestSnapshot = null;
let exitSent = false;
let debugEl;
let pingMs = null;
let pingTimer;
let inputSeq = 0;
let isPivoting = false;
const controlsTarget = new THREE.Vector3();
let vehicleTuning = null;

init();

async function init() {
  await loadEnv();
  ({ scene, camera, renderer, controls, stats } = setupScene());
  remoteManager = createRemoteManager(scene);
  mapManager = createMapManager(scene);

  controls.addEventListener('start', () => {
    isPivoting = true;
  });
  controls.addEventListener('end', () => {
    isPivoting = false;
  });

  debugEl = document.getElementById('debug');

  localInput = createMovementState();
  unbindInput = bindInput(localInput);

  connectNetwork();
  window.addEventListener('resize', onWindowResize);
  renderer.setAnimationLoop(animate);
  onWindowResize();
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

  if (socket && socket.connected && now - lastInputSync > INPUT_SEND_INTERVAL_MS) {
    sendInput(socket, {
      forward: localInput.forward,
      right: localInput.right,
      brake: localInput.brake,
      reset: localInput.reset,
      seq: ++inputSeq
    });
    lastInputSync = now;
  }

  const follow = remoteManager.getMesh(clientId);
  if (follow) {
    const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(follow.quaternion).normalize();
    const desiredPos = follow.position
      .clone()
      .addScaledVector(forward, CAMERA_DISTANCE)
      .add(new THREE.Vector3(0, CAMERA_HEIGHT, 0));
    const lerpFactor = 1 - Math.exp(-CAMERA_LERP_STRENGTH * dt);

    if (!isPivoting) {
      camera.position.lerp(desiredPos, lerpFactor);
    }

    controlsTarget.copy(follow.position);
    controls.target.lerp(controlsTarget, lerpFactor);
    controls.update();
  }

  remoteManager.update(dt);

  renderer.render(scene, camera);
  stats.update();

  updateDebug(now, dt, follow);
}

function connectNetwork() {
  socket = connectToServer({
    onWelcome: handleWelcome,
    onState: handleRemoteState,
    onBatch: handleRemoteBatch,
    onSpawn: handleRemoteSpawn,
    onDespawn: handleRemoteDespawn,
    onInput: handleIncomingInput,
    onMapData: handleMapData,
    onVehicleTuning: handleVehicleTuning
  });

  socket.on('ping-ack', (sentAt) => {
    if (typeof sentAt === 'number') {
      pingMs = Math.max(0, performance.now() - sentAt);
    }
  });

  if (pingTimer) clearInterval(pingTimer);
  pingTimer = setInterval(() => {
    if (socket && socket.connected) {
      socket.emit('ping-check', performance.now());
    }
  }, PING_INTERVAL_MS);
}

async function handleWelcome({ id }) {
  clientId = id;
}

function handleRemoteState(payload) {
  latestSnapshot = { ...payload, _ts: performance.now() };
  remoteManager.handleStateSnapshot(payload);
}
function handleRemoteBatch(payload) {
  latestSnapshot = { ...payload, _ts: performance.now() };
  remoteManager.handleStateSnapshot(payload);
}

function handleRemoteSpawn({ id }) {
  remoteManager.handleRemoteSpawn({ id });
}

function handleRemoteDespawn({ id }) {
  if (!id) return;
  remoteManager.handleRemoteDespawn({ id });
}

function handleIncomingInput(payload) {
  // noop client side; server-authoritative
}

function handleMapData(mapData) {
  mapManager?.rebuild(mapData);
}

function handleVehicleTuning(payload) {
  vehicleTuning = payload && typeof payload === 'object' ? payload : null;
  if (vehicleTuning && remoteManager && typeof remoteManager.setVehicleTuning === 'function') {
    remoteManager.setVehicleTuning(vehicleTuning);
  }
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

function updateDebug(now, dt, follow) {
  if (!debugEl) return;
  const fps = dt > 0 ? 1 / dt : 0;
  const lines = [
    `Client ID: ${clientId || '…'}`,
    `Ping: ${pingMs !== null ? `${Math.round(pingMs)} ms` : '…'}`,
    `FPS: ${Number.isFinite(fps) ? fps.toFixed(0) : '…'}`
  ];
  debugEl.textContent = lines.join('\n');
}

function fmtNum(v) {
  return typeof v === 'number' && Number.isFinite(v) ? v.toFixed(3) : '…';
}
