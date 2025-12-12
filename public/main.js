import * as THREE from 'three';
import { setupScene } from './scene.js';
import { initPhysics, createCar, updateWheels } from './physics.js';
import { createMovementState, bindInput } from './input.js';
import { connectToServer, sendState } from './network.js';
import { createRemoteManager } from './remote.js';

let camera;
let scene;
let renderer;
let stats;
let physics;
let physicsHelper;
let controls;
let car;
let chassis;
let wheels = [];
let movement;
let vehicleController;
let socket;
let clientId;
let remoteManager;
const NETWORK_INTERVAL_MS = 70;
let lastNetworkSync = 0;
let unbindInput;

init();

async function init() {
  ({ scene, camera, renderer, controls, stats } = setupScene());
  renderer.setAnimationLoop(animate);

  ({ physics, physicsHelper } = await initPhysics(scene));
  ({ car, chassis, vehicleController, wheels } = createCar({ physics, scene }));

  movement = createMovementState();
  unbindInput = bindInput(movement);
  window.addEventListener('resize', onWindowResize);

  remoteManager = createRemoteManager(scene);
  connectNetwork();

  onWindowResize();
}

function updateCarControl() {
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
  vehicleController.setWheelEngineForce(0, engineForce);
  vehicleController.setWheelEngineForce(1, engineForce);

  const currentSteering = vehicleController.wheelSteering(0);
  const steerDirection = movement.right;
  const steerAngle = Math.PI / 4;
  const steering = THREE.MathUtils.lerp(currentSteering, steerAngle * steerDirection, 0.25);

  vehicleController.setWheelSteering(0, steering);
  vehicleController.setWheelSteering(1, steering);

  const wheelBrake = movement.brake * brakeForce;
  vehicleController.setWheelBrake(0, wheelBrake);
  vehicleController.setWheelBrake(1, wheelBrake);
  vehicleController.setWheelBrake(2, wheelBrake);
  vehicleController.setWheelBrake(3, wheelBrake);
}

function onWindowResize() {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
}

function animate() {
  if (vehicleController) {
    updateCarControl();
    vehicleController.updateVehicle(1 / 60);
    updateWheels(vehicleController, wheels);
  }

  if (socket && socket.connected && car) {
    const now = performance.now();
    if (now - lastNetworkSync > NETWORK_INTERVAL_MS) {
      sendState(socket, {
        position: car.position.toArray(),
        quaternion: car.quaternion.toArray()
      });
      lastNetworkSync = now;
    }
  }

  if (controls && car) {
    controls.target.copy(car.position);
    controls.update();
  }

  if (physicsHelper) physicsHelper.update();

  renderer.render(scene, camera);
  stats.update();
}

function connectNetwork() {
  socket = connectToServer({
    onWelcome: ({ id }) => {
      clientId = id;
    },
    onState: handleRemoteState,
    onBatch: handleRemoteBatch,
    onSpawn: handleRemoteSpawn,
    onDespawn: handleRemoteDespawn
  });
}

function handleRemoteState(payload) {
  if (!payload || payload.id === clientId) return;
  remoteManager.handleRemoteState(payload);
}

function handleRemoteBatch(states) {
  if (!states || !Array.isArray(states)) return;
  remoteManager.handleRemoteBatch(states.filter((s) => s.id !== clientId));
}

function handleRemoteSpawn({ id }) {
  if (!id || id === clientId) return;
  remoteManager.handleRemoteSpawn({ id });
}

function handleRemoteDespawn({ id }) {
  if (!id) return;
  remoteManager.handleRemoteDespawn({ id });
}

window.addEventListener('beforeunload', () => {
  if (unbindInput) unbindInput();
});
