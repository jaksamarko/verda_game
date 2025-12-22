import * as THREE from 'three';
import { clone } from 'three/addons/utils/SkeletonUtils.js';
import { SelectiveGLTFLoader } from './SelectiveGLTFLoader.js';
import { getEnv } from './env.js';

// Asset paths are relative to `public/` and served by Express via `express.static(publicDir)`.
// Keep all asset path rules centralized here to avoid regressions and 404s.
const ASSET_BASE = '/assets/';
const CAR_ASSET_BASE = `${ASSET_BASE}cars/`;

// Vehicle models live under `public/assets/cars/*`.
const vehicleLoader = new SelectiveGLTFLoader(CAR_ASSET_BASE);

// Tuning constants
const REMOTE_SMOOTHING_RATE = 6; // higher = snappier interpolation

const DEBUG_AXES_NAME = '__remote_axes_helper__';

const bodyModelPromise = loadBodyModel();

/**
 * Creates a manager for displaying other players/clients.
 *
 * Expected payload shape:
 * - `{ id: string, position?: [x,y,z], quaternion?: [x,y,z,w] }`
 * - snapshot: `{ cars: Array<payload> }`
 */
export function createRemoteManager(scene) {
  const remoteCars = new Map();
  const lerpPos = new THREE.Vector3();
  const currentQuat = new THREE.Quaternion();
  const targetQuat = new THREE.Quaternion();
  const tmpQuat = new THREE.Quaternion();
  const steerQuat = new THREE.Quaternion();
  const spinQuat = new THREE.Quaternion();
  const Y_AXIS = new THREE.Vector3(0, 1, 0);
  const X_AXIS = new THREE.Vector3(1, 0, 0);

  function ensureRemoteCar(id) {
    if (!id) return null;
    const existing = remoteCars.get(id);
    if (existing) return existing;

    const mesh = createFallbackMesh();
    scene.add(mesh);

    const entry = {
      id,
      mesh,
      targetPosition: new THREE.Vector3().copy(mesh.position),
      targetQuaternion: new THREE.Quaternion().copy(mesh.quaternion),
      wheelNodes: [],
      wheelRestQuaternions: [],
      targetWheelSteering: [],
      targetWheelRotation: [],
      debugBoxHelper: null
    };
    remoteCars.set(id, entry);

    syncDebugHelpers(entry, scene);
    bindWheelNodes(entry);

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

        replaceEntryMesh(entry, replacement);
        scene.add(replacement);

        syncDebugHelpers(entry, scene);
        bindWheelNodes(entry);
      })
      .catch((err) => {
        console.warn('[RemoteManager] Failed to upgrade mesh', err);
      });
  }

  function replaceEntryMesh(entry, newMesh) {
    if (!entry || !newMesh) return;

    // Removing the old mesh also removes any child wheels/axes attached to it.
    if (entry.mesh) {
      try {
        scene.remove(entry.mesh);
      } catch (_) {}
    }

    entry.mesh = newMesh;
    entry.wheelNodes = [];
    entry.wheelRestQuaternions = [];
  }

  function destroyEntry(entry) {
    if (!entry) return;

    try {
      if (entry.debugBoxHelper) scene.remove(entry.debugBoxHelper);
    } catch (_) {}

    try {
      if (entry.mesh) scene.remove(entry.mesh);
    } catch (_) {}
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

    // Optional wheel state from server: [{ steering, rotation }, ...]
    if (Array.isArray(payload.wheels)) {
      entry.targetWheelSteering = payload.wheels.map((w) => (typeof w?.steering === 'number' ? w.steering : 0));
      entry.targetWheelRotation = payload.wheels.map((w) => (typeof w?.rotation === 'number' ? w.rotation : 0));
    }
  }

  function handleRemoteState(payload) {
    if (!payload) return;
    if (!payload.id) return;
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
      destroyEntry(entry);
      remoteCars.delete(id);
    }
  }

  function update(dt) {
    const debug = debugEnabled();
    remoteCars.forEach((entry) => {
      const t = Math.min(1, dt * REMOTE_SMOOTHING_RATE);
      lerpPos.copy(entry.mesh.position).lerp(entry.targetPosition, t);
      entry.mesh.position.copy(lerpPos);

      currentQuat.copy(entry.mesh.quaternion);
      targetQuat.copy(entry.targetQuaternion);
      tmpQuat.copy(currentQuat).slerp(targetQuat, t);
      entry.mesh.quaternion.copy(tmpQuat);

      // Apply wheel steering/spin to wheel nodes already present in the GLB.
      if (entry.wheelNodes && entry.wheelNodes.length) {
        for (let i = 0; i < entry.wheelNodes.length; i += 1) {
          const wheel = entry.wheelNodes[i];
          const rest = entry.wheelRestQuaternions[i];
          if (!wheel || !rest) continue;

          const steering = entry.targetWheelSteering?.[i] ?? 0;
          const rotation = entry.targetWheelRotation?.[i] ?? 0;

          steerQuat.setFromAxisAngle(Y_AXIS, steering);
          spinQuat.setFromAxisAngle(X_AXIS, rotation);
          wheel.quaternion.copy(rest).multiply(steerQuat).multiply(spinQuat);
        }
      }

      if (debug && entry.debugBoxHelper) {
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
    // NOTE: This must stay in sync with the actual folder layout under `public/assets/cars/`.
    // Previously this was `'/assets/suv.glb'` which 404'd because the file is in `/assets/cars/`.
    const root = await vehicleLoader.load('suv.glb', {
      textures: { map: `${CAR_ASSET_BASE}Textures/colormap.png` }
    });

    centerToOrigin(root);

    const bodyGroup = clone(root);

    bodyGroup.traverse((obj) => {
      if (!obj.isMesh) return;
      obj.castShadow = true;
      obj.receiveShadow = true;
      obj.material = obj.material ? obj.material.clone() : new THREE.MeshStandardMaterial();
      obj.material.needsUpdate = true;
    });

    return { bodyGroup };
  } catch (err) {
    console.warn('[RemoteManager] Failed to load GLB body model', { url: `${CAR_ASSET_BASE}suv.glb`, err });
    return null;
  }
}

function syncDebugHelpers(entry, sceneRef) {
  if (!debugEnabled() || !entry || !entry.mesh || !sceneRef) return;

  // Box helper lives in the scene (not under the mesh) so it survives mesh replacement.
  if (!entry.debugBoxHelper) {
    entry.debugBoxHelper = new THREE.Box3Helper(new THREE.Box3().setFromObject(entry.mesh), 0xff00ff);
    sceneRef.add(entry.debugBoxHelper);
  }

  // Axes helper is attached to the mesh so it gets removed on mesh replacement.
  const existingAxes = entry.mesh.getObjectByName(DEBUG_AXES_NAME);
  if (!existingAxes) {
    const axes = new THREE.AxesHelper(1.5);
    axes.name = DEBUG_AXES_NAME;
    axes.renderOrder = 1;
    axes.visible = true;
    entry.mesh.add(axes);
  }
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

function bindWheelNodes(entry) {
  if (!entry || !entry.mesh) return;

  const wheelNodes = findWheelNodes(entry.mesh);
  entry.wheelNodes = wheelNodes;
  entry.wheelRestQuaternions = wheelNodes.map((w) => w.quaternion.clone());
}

function findWheelNodes(root) {
  const candidates = [];
  root.updateMatrixWorld(true);
  const parentInv = new THREE.Matrix4().copy(root.matrixWorld).invert();
  const relPos = new THREE.Vector3();
  const worldPos = new THREE.Vector3();

  root.traverse((obj) => {
    if (!obj || !obj.name) return;
    const name = obj.name.toLowerCase();
    if (!name.startsWith('wheel')) return;

    // Only bind the actual wheel nodes. Many exports include grouping nodes like
    // "wheel-back"; we only want names containing left/right.
    if (!name.includes('left') && !name.includes('right')) return;

    obj.updateMatrixWorld(true);
    worldPos.setFromMatrixPosition(obj.matrixWorld);
    relPos.copy(worldPos).applyMatrix4(parentInv);
    const isLeft = name.includes('left');
    const isFront = name.includes('front');
    const isRear = name.includes('rear') || name.includes('back');
    candidates.push({ obj, x: relPos.x, z: relPos.z, isLeft, isFront, isRear, name });
  });

  const pool = candidates;

  // Prefer a stable ordering matching server wheel indices:
  // 0: front-left, 1: front-right, 2: rear-left, 3: rear-right
  // Use name tokens first (front/rear/back + left/right) so this works across
  // different modeling coordinate conventions.
  pool.sort((a, b) => {
    const axleRank = (w) => {
      if (w.isFront) return 0;
      if (w.isRear) return 1;
      // Fallback: treat "front" as the smaller |z|? not reliable, so just use z sign.
      return 2;
    };
    const ar = axleRank(a);
    const br = axleRank(b);
    if (ar !== br) return ar - br;

    if (a.isLeft !== b.isLeft) return a.isLeft ? -1 : 1;

    // Final fallback: positional ordering for unnamed wheels.
    if (a.z !== b.z) return a.z - b.z;
    return a.x - b.x;
  });

  // In case the GLB includes extra wheel-related nodes, prefer the first 4.
  return pool.slice(0, 4).map((c) => c.obj);
}