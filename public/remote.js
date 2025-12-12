import * as THREE from 'three';

export function createRemoteManager(scene) {
  const remoteCars = new Map();
  const geometry = new THREE.BoxGeometry(2, 1, 4);
  const baseMaterial = new THREE.MeshStandardMaterial({ color: 0x0044aa });

  function ensureRemoteCar(id) {
    if (remoteCars.has(id)) return remoteCars.get(id);
    const mesh = new THREE.Mesh(geometry, baseMaterial.clone());
    mesh.castShadow = true;
    mesh.position.set(0, 1, 0);
    scene.add(mesh);
    remoteCars.set(id, mesh);
    return mesh;
  }

  function applyRemoteTransform(mesh, payload) {
    if (!mesh) return;
    const { position, quaternion } = payload;
    if (Array.isArray(position) && position.length === 3) {
      mesh.position.fromArray(position);
    }
    if (Array.isArray(quaternion) && quaternion.length === 4) {
      mesh.quaternion.fromArray(quaternion);
    }
  }

  function handleRemoteState(payload) {
    if (!payload) return;
    const mesh = ensureRemoteCar(payload.id);
    applyRemoteTransform(mesh, payload);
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
    const mesh = remoteCars.get(id);
    if (mesh) {
      scene.remove(mesh);
      remoteCars.delete(id);
    }
  }

  return {
    handleRemoteState,
    handleRemoteBatch,
    handleRemoteSpawn,
    handleRemoteDespawn
  };
}
