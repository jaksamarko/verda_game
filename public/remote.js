import * as THREE from 'three';
import { clone } from 'three/addons/utils/SkeletonUtils.js';
import { SelectiveGLTFLoader } from './SelectiveGLTFLoader.js';
import { getEnv } from './env.js';

const gltfLoader = new SelectiveGLTFLoader('/assets/');
const bodyModelPromise = loadBodyModel();
const wheelModelPromise = loadWheelModel();

export function createRemoteManager(scene) {
  const remoteCars = new Map();
  const lerpPos = new THREE.Vector3();
  const currentQuat = new THREE.Quaternion();
  const targetQuat = new THREE.Quaternion();
  const tmpQuat = new THREE.Quaternion();

  function ensureRemoteCar(id) {
    if (remoteCars.has(id)) return remoteCars.get(id);
    const mesh = createFallbackMesh();
    scene.add(mesh);

    const entry = {
      mesh,
      targetPosition: new THREE.Vector3().copy(mesh.position),
      targetQuaternion: new THREE.Quaternion().copy(mesh.quaternion),
      wheels: [],
      wheelAnchors: []
    };
    remoteCars.set(id, entry);

    attachDebugHelpers(entry, scene);
    attachWheelMeshes(entry);

    upgradeMeshWhenReady(id);
    return entry;
  }

  function createFallbackMesh() {
    const group = new THREE.Group();
    group.position.set(0, 1, 0);
    return group;
  }

  function upgradeMeshWhenReady(id) {
    bodyModelPromise
      .then((template) => {
        if (!template) return;
        const entry = remoteCars.get(id);
        if (!entry) return;

        const replacement = clone(template.bodyGroup);
        replacement.position.copy(entry.mesh.position);
        replacement.quaternion.copy(entry.mesh.quaternion);
        replacement.scale.copy(entry.mesh.scale);

        scene.add(replacement);
        scene.remove(entry.mesh);
        entry.mesh = replacement;
        entry.wheelAnchors = template.wheelAnchors || [];

        attachDebugHelpers(entry, scene);
        attachWheelMeshes(entry);
      })
      .catch((err) => {
        console.warn('[RemoteManager] Failed to upgrade mesh', err);
      });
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

      if (debugEnabled() && entry.debugBoxHelper) {
        entry.debugBoxHelper.box.setFromObject(entry.mesh);
        entry.debugBoxHelper.updateMatrixWorld(true);
      }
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

async function loadBodyModel() {
  try {
    const root = await gltfLoader.load('suv.glb', {
      textures: { map: '/assets/Textures/colormap.png' }
    });

    centerToOrigin(root);

    const wheelAnchors = findWheelAnchors(root);
    const bodyGroup = clone(root);

    bodyGroup.traverse((obj) => {
      if (!obj.isMesh) return;
      obj.castShadow = true;
      obj.receiveShadow = true;
      obj.material = obj.material ? obj.material.clone() : new THREE.MeshStandardMaterial();
      obj.material.needsUpdate = true;
    });

    return { bodyGroup, wheelAnchors };
  } catch (err) {
    console.warn('[RemoteManager] Failed to load GLB body model', err);
    return null;
  }
}

async function loadWheelModel() {
  try {
    const wheelGroup = await gltfLoader.load('wheel-default.glb');
    wheelGroup.traverse((obj) => {
      if (!obj.isMesh) return;
      obj.castShadow = true;
      obj.receiveShadow = true;
    });
    return wheelGroup;
  } catch (err) {
    console.warn('[RemoteManager] Failed to load wheel model', err);
    return null;
  }
}

function attachDebugHelpers(entry, sceneRef) {
  if (!debugEnabled() || !entry || entry.debugAttached || !sceneRef) return;

  const boxHelper = new THREE.Box3Helper(new THREE.Box3().setFromObject(entry.mesh), 0xff00ff);
  sceneRef.add(boxHelper);
  entry.debugBoxHelper = boxHelper;

  const axes = new THREE.AxesHelper(1.5); // show orientation of the car root
  axes.renderOrder = 1;
  axes.visible = true;
  entry.mesh.add(axes);

  entry.debugAttached = true;
}

function getDebugFlag() {
  try {
    if (typeof process !== 'undefined' && process.env && typeof process.env.DEBUG === 'string') {
      return process.env.DEBUG.toLowerCase() === 'true';
    }
  } catch (_) {}
  try {
    if (typeof window !== 'undefined') {
      if (typeof window.DEBUG === 'boolean') return window.DEBUG;
      const fromQuery = new URLSearchParams(window.location.search).get('debug');
      if (fromQuery && fromQuery.toLowerCase() === 'true') return true;
      const stored = window.localStorage && window.localStorage.getItem('DEBUG');
      if (stored && stored.toLowerCase() === 'true') return true;
    }
  } catch (_) {}
  return false;
}

function debugEnabled() {
  const envVal = getEnv('DEBUG');
  if (typeof envVal === 'string') {
    return envVal.toLowerCase() === 'true';
  }
  if (typeof envVal === 'boolean') {
    return envVal;
  }
  return getDebugFlag();
}

function centerToOrigin(root) {
  root.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(root);
  if (box.isEmpty()) return;
  const center = box.getCenter(new THREE.Vector3());
  root.position.sub(center);
  root.updateMatrixWorld(true);
}

function attachWheelMeshes(entry) {
  wheelModelPromise
    .then((template) => {
      if (!template || !entry || !entry.mesh) return;

      const baseQuat = template.quaternion ? template.quaternion.clone() : new THREE.Quaternion();
      const baseScale = template.scale ? template.scale.clone() : new THREE.Vector3(1, 1, 1);

      // remove old wheels if any
      if (entry.wheels && Array.isArray(entry.wheels)) {
        entry.wheels.forEach((w) => {
          try {
            entry.mesh.remove(w);
          } catch (_) {}
        });
      }

      const anchors = entry.wheelAnchors && entry.wheelAnchors.length ? entry.wheelAnchors : findWheelAnchors(entry.mesh);
      const wheels = (anchors.length ? anchors : []).map((anchor) => {
        const wheel = clone(template);
        if (anchor.matrix) {
          const pos = new THREE.Vector3();
          const quat = new THREE.Quaternion();
          const scl = new THREE.Vector3();
          anchor.matrix.decompose(pos, quat, scl);
          wheel.position.copy(pos);
          wheel.quaternion.copy(quat).multiply(baseQuat);
          wheel.scale.copy(baseScale).multiply(scl);
          wheel.updateMatrixWorld(true);
        } else {
          // No anchor? skip this wheel
          return null;
        }

        entry.mesh.add(wheel);
        return wheel;
      });

      entry.wheels = wheels.filter(Boolean);
    })
    .catch((err) => {
      console.warn('[RemoteManager] Failed to attach wheels', err);
    });
}

function findWheelAnchors(root) {
  const anchors = [];
  root.updateMatrixWorld(true);
  const parentInv = new THREE.Matrix4().copy(root.matrixWorld).invert();

  root.traverse((obj) => {
    if (!obj.name || !obj.name.toLowerCase().startsWith('wheel')) return;
    obj.updateMatrixWorld(true);
    const rel = new THREE.Matrix4().copy(obj.matrixWorld).premultiply(parentInv);
    anchors.push({ matrix: rel });

    // hide original anchor meshes to avoid double wheels if they are actual wheels
    if (obj.isMesh) obj.visible = false;
  });

  return anchors;
}