import * as THREE from 'three';
import { RapierPhysics } from 'three/addons/physics/RapierPhysics.js';
import { RapierHelper } from 'three/addons/helpers/RapierHelper.js';

export async function initPhysics(scene) {
  const physics = await RapierPhysics();
  const physicsHelper = new RapierHelper(physics.world);
  scene.add(physicsHelper);
  physics.addScene(scene);
  return { physics, physicsHelper };
}

export function createCar({ physics, scene }) {
  const geometry = new THREE.BoxGeometry(2, 1, 4);
  const material = new THREE.MeshStandardMaterial({ color: 0xff0000 });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.castShadow = true;
  mesh.position.y = 1;
  scene.add(mesh);
  const car = mesh;

  physics.addMesh(mesh, 10, 0.8);
  const chassis = mesh.userData.physics.body;

  const vehicleController = physics.world.createVehicleController(chassis);
  const wheels = [];

  addWheel(vehicleController, wheels, { x: -1, y: 0, z: -1.5 }, car);
  addWheel(vehicleController, wheels, { x: 1, y: 0, z: -1.5 }, car);
  addWheel(vehicleController, wheels, { x: -1, y: 0, z: 1.5 }, car);
  addWheel(vehicleController, wheels, { x: 1, y: 0, z: 1.5 }, car);

  vehicleController.setWheelSteering(0, Math.PI / 4);
  vehicleController.setWheelSteering(1, Math.PI / 4);

  return { car, chassis, vehicleController, wheels };
}

export function removeVehicle(physics, scene, vehicle) {
  if (!vehicle || !vehicle.car) return;
  if (physics && physics.removeMesh) {
    physics.removeMesh(vehicle.car);
  }
  scene.remove(vehicle.car);
}

export function updateWheels(vehicleController, wheels) {
  if (!vehicleController) return;

  const wheelSteeringQuat = new THREE.Quaternion();
  const wheelRotationQuat = new THREE.Quaternion();
  const up = new THREE.Vector3(0, 1, 0);

  wheels.forEach((wheel, index) => {
    const wheelAxleCs = vehicleController.wheelAxleCs(index);
    const connection = vehicleController.wheelChassisConnectionPointCs(index).y || 0;
    const suspension = vehicleController.wheelSuspensionLength(index) || 0;
    const steering = vehicleController.wheelSteering(index) || 0;
    const rotationRad = vehicleController.wheelRotation(index) || 0;

    wheel.position.y = connection - suspension;

    wheelSteeringQuat.setFromAxisAngle(up, steering);
    wheelRotationQuat.setFromAxisAngle(wheelAxleCs, rotationRad);

    wheel.quaternion.multiplyQuaternions(wheelSteeringQuat, wheelRotationQuat);
  });
}

function addWheel(vehicleController, wheels, pos, carMesh) {
  const wheelRadius = 0.3;
  const wheelWidth = 0.4;
  const suspensionRestLength = 0.8;
  const wheelDirection = { x: 0.0, y: -1.0, z: 0.0 };
  const wheelAxle = { x: -1.0, y: 0.0, z: 0.0 };

  const index = wheels.length;
  vehicleController.addWheel(pos, wheelDirection, wheelAxle, suspensionRestLength, wheelRadius);
  vehicleController.setWheelSuspensionStiffness(index, 24.0);
  vehicleController.setWheelFrictionSlip(index, 1000.0);
  vehicleController.setWheelSteering(index, pos.z < 0);

  const geometry = new THREE.CylinderGeometry(wheelRadius, wheelRadius, wheelWidth, 16);
  geometry.rotateZ(Math.PI * 0.5);
  const material = new THREE.MeshStandardMaterial({ color: 0x000000 });
  const wheel = new THREE.Mesh(geometry, material);
  wheel.castShadow = true;
  wheel.position.copy(pos);
  wheels.push(wheel);
  carMesh.add(wheel);
}
