import * as THREE from 'three';

export function createRemoteManager(scene) {
  const remoteCars = new Map();
  const geometry = new THREE.BoxGeometry(2, 1, 4);
  const baseMaterial = new THREE.MeshStandardMaterial({ color: 0x0044aa });
  const lerpPos = new THREE.Vector3();
  const targetPos = new THREE.Vector3();
  const currentQuat = new THREE.Quaternion();
  const targetQuat = new THREE.Quaternion();
  const tmpQuat = new THREE.Quaternion();

  function ensureRemoteCar(id) {
    if (remoteCars.has(id)) return remoteCars.get(id);
    const mesh = new THREE.Mesh(geometry, baseMaterial.clone());
    mesh.castShadow = true;
    mesh.position.set(0, 1, 0);
    scene.add(mesh);
    remoteCars.set(id, {
      mesh,
      targetPosition: new THREE.Vector3().copy(mesh.position),
      targetQuaternion: new THREE.Quaternion().copy(mesh.quaternion)
    });
    return remoteCars.get(id);
  }

  function applyRemoteTransform(entry, payload) {
    if (!entry) return;
    const { position, quaternion } = payload;
    if (Array.isArray(position) && position.length === 3) {
      entry.targetPosition.fromArray(position);
    }
    if (Array.isArray(quaternion) && quaternion.length === 4) {
      entry.targetQuaternion.fromArray(quaternion);
    }
  }

  function handleRemoteState(payload) {
    if (!payload) return;
    const entry = ensureRemoteCar(payload.id);
    applyRemoteTransform(entry, payload);
  }

  function handleStateSnapshot(payload) {
    if (!payload || !Array.isArray(payload.cars)) return;
    payload.cars.forEach((car) => handleRemoteState(car));
  }

  function handleRemoteBatch(states) {
    if (!states || !Array.isArray(states)) return;
    states.forEach(handleRemoteState);
  }

  function handleRemoteSpawn({ id }) {
    if (!id) return;
    ensureRemoteCar(id);
  }

  function handleRemoteDespawn({ id }) {
    if (!id) return;
    const entry = remoteCars.get(id);
    if (entry) {
      scene.remove(entry.mesh);
      remoteCars.delete(id);
    }
  }

  function update(dt) {
    remoteCars.forEach((entry) => {
      lerpPos.copy(entry.mesh.position).lerp(entry.targetPosition, Math.min(1, dt * 6));
      entry.mesh.position.copy(lerpPos);

      currentQuat.copy(entry.mesh.quaternion);
      targetQuat.copy(entry.targetQuaternion);
      tmpQuat.copy(currentQuat).slerp(targetQuat, Math.min(1, dt * 6));
      entry.mesh.quaternion.copy(tmpQuat);
    });
  }

  return {
    handleRemoteState,
    handleRemoteBatch,
    handleRemoteSpawn,
    handleRemoteDespawn,
    handleStateSnapshot,
    getMesh: (id) => remoteCars.get(id)?.mesh,
    update
  };
}
