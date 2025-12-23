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
const DEBUG_COLLIDER_NAME = '__remote_collider_helper__';
const DEBUG_WHEEL_RAYS_NAME = '__remote_wheel_rays__';
const DEBUG_WHEEL_CONTACTS_NAME = '__remote_wheel_contacts__';
const VISUAL_ROOT_NAME = '__car_visual_root__';

// Keep in sync with server chassis collider in `physics-server.js`:
// RAPIER.ColliderDesc.cuboid(1, 0.5, 2)
const CHASSIS_HALF_EXTENTS = new THREE.Vector3(1, 0.5, 2);

// Keep in sync with wheel setup in `physics-server.js`.
// These read from env.json (loaded before RemoteManager is created), with server-matching defaults.
function envNumber(key, fallback) {
  const raw = getEnv(key, fallback);
  const num = typeof raw === 'number' ? raw : Number.parseFloat(String(raw));
  return Number.isFinite(num) ? num : fallback;
}

function wheelConnectionY() {
  return envNumber('WHEEL_CONNECTION_Y', 0);
}

function wheelRestLength() {
  return Math.max(0, envNumber('WHEEL_SUSPENSION_REST_LENGTH', 0.45));
}

function wheelRadius() {
  return Math.max(0.05, envNumber('WHEEL_RADIUS', 0.25));
}

const WHEEL_DIRECTION_LOCAL = new THREE.Vector3(0, -1, 0);

// Shared geometry/material for collider outlines (avoid per-car allocations).
const SHARED_COLLIDER_EDGES = (() => {
  const unitBox = new THREE.BoxGeometry(1, 1, 1);
  const edges = new THREE.EdgesGeometry(unitBox, 1);
  unitBox.dispose();
  return edges;
})();

const SHARED_COLLIDER_MATERIAL = new THREE.LineBasicMaterial({
  color: 0xff00ff,
  transparent: true,
  opacity: 0.9
});

const SHARED_WHEEL_RAY_MATERIAL = new THREE.LineBasicMaterial({
  color: 0x00ffff,
  transparent: true,
  opacity: 0.9
});

const SHARED_WHEEL_CONTACT_MATERIAL = new THREE.PointsMaterial({
  color: 0x00ffff,
  size: 0.08,
  sizeAttenuation: true
});

const bodyModelPromise = loadBodyModel();

let SERVER_TUNING = null;

function tuningWheelConnectionY() {
  const v = SERVER_TUNING?.wheelConnectionY;
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  return wheelConnectionY();
}

function tuningWheelRestLength() {
  const v = SERVER_TUNING?.wheelSuspensionRestLength;
  if (typeof v === 'number' && Number.isFinite(v)) return Math.max(0, v);
  return wheelRestLength();
}

function tuningWheelRadius() {
  const v = SERVER_TUNING?.wheelRadius;
  if (typeof v === 'number' && Number.isFinite(v)) return Math.max(0.05, v);
  return wheelRadius();
}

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
  const tmpWheelPos = new THREE.Vector3();
  const tmpDesiredWorld = new THREE.Vector3();

  function getPhysicsWheelConnectionPoints() {
    const points = Array.isArray(SERVER_TUNING?.wheelConnectionPointsCs) ? SERVER_TUNING.wheelConnectionPointsCs : null;
    if (points && points.length >= 4) return points;
    const cy = tuningWheelConnectionY();
    return [
      { x: -1, y: cy, z: -1.5 },
      { x: 1, y: cy, z: -1.5 },
      { x: -1, y: cy, z: 1.5 },
      { x: 1, y: cy, z: 1.5 }
    ];
  }

  function reorderWheelsToPhysics(entry) {
    if (!entry || !entry.wheelNodes?.length || !entry.wheelRestMeshLocalPositions?.length) return;
    const points = getPhysicsWheelConnectionPoints();
    if (!points) return;

    // Greedy nearest-neighbor assignment from physics wheel slots -> model wheel nodes.
    const available = new Set(entry.wheelNodes.map((_, idx) => idx));
    const order = new Array(4).fill(null);

    for (let i = 0; i < 4; i += 1) {
      const p = points[i];
      if (!p) continue;
      const px = typeof p.x === 'number' ? p.x : 0;
      const py = typeof p.y === 'number' ? p.y : 0;
      const pz = typeof p.z === 'number' ? p.z : 0;

      let bestIdx = null;
      let bestDist = Infinity;
      available.forEach((j) => {
        const lp = entry.wheelRestMeshLocalPositions[j];
        if (!lp) return;
        const dx = lp.x - px;
        const dy = lp.y - py;
        const dz = lp.z - pz;
        // Weight Y less; X/Z matter most for mapping.
        const dist = dx * dx + dz * dz + 0.25 * dy * dy;
        if (dist < bestDist) {
          bestDist = dist;
          bestIdx = j;
        }
      });

      if (bestIdx != null) {
        order[i] = bestIdx;
        available.delete(bestIdx);
      }
    }

    // If assignment failed for any slot, bail (don’t scramble existing ordering).
    if (order.some((v) => v == null)) return;

    const reindex = (arr) => order.map((idx) => arr[idx]);
    entry.wheelNodes = reindex(entry.wheelNodes);
    entry.wheelRestQuaternions = reindex(entry.wheelRestQuaternions);
    entry.wheelRestPositions = reindex(entry.wheelRestPositions);
    entry.wheelRestMeshLocalPositions = reindex(entry.wheelRestMeshLocalPositions);
  }

  function maybeLogModelWheelPoints(entry) {
    if (!debugEnabled()) return;
    if (!entry || entry._loggedWheelPoints) return;
    if (!entry.wheelRestMeshLocalPositions || entry.wheelRestMeshLocalPositions.length < 4) return;
    entry._loggedWheelPoints = true;
    const points = entry.wheelRestMeshLocalPositions.slice(0, 4).map((p) => ({
      x: Number(p.x.toFixed(4)),
      y: Number(p.y.toFixed(4)),
      z: Number(p.z.toFixed(4))
    }));
    console.log('[RemoteManager] Model wheel connection points (chassis space). Paste into env.json as wheelConnectionPointsCs:', points);
  }

  function applyVisualAlignment(entry) {
    if (!entry || entry.visualAligned) return;
    if (!SERVER_TUNING || !Array.isArray(SERVER_TUNING.wheelConnectionPointsCs)) return;
    if (!entry.wheelRestMeshLocalPositions || entry.wheelRestMeshLocalPositions.length < 4) return;

    const visualRoot = entry.mesh?.getObjectByName?.(VISUAL_ROOT_NAME);
    if (!visualRoot) return;

    const restLen = tuningWheelRestLength();
    const points = SERVER_TUNING.wheelConnectionPointsCs;
    const expected = new THREE.Vector3();
    const delta = new THREE.Vector3();
    let count = 0;

    for (let i = 0; i < 4; i += 1) {
      const p = points[i];
      if (!p) continue;
      const vx = typeof p.x === 'number' ? p.x : (i % 2 === 0 ? -1 : 1);
      const vy = typeof p.y === 'number' ? p.y : tuningWheelConnectionY();
      const vz = typeof p.z === 'number' ? p.z : (i < 2 ? -1.5 : 1.5);
      expected.set(vx, vy, vz).addScaledVector(WHEEL_DIRECTION_LOCAL, restLen);
      delta.add(expected).sub(entry.wheelRestMeshLocalPositions[i]);
      count += 1;
    }

    if (!count) return;
    delta.multiplyScalar(1 / count);
    visualRoot.position.add(delta);
    entry.visualAligned = true;
  }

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
      wheelRestPositions: [],
      wheelRestMeshLocalPositions: [],
      visualAligned: false,
      _loggedWheelPoints: false,
      targetWheelSteering: [],
      targetWheelRotation: [],
      targetWheelSuspension: [],
      debugBoxHelper: null,
      debugColliderHelper: null,
      debugWheelRays: null,
      debugWheelContacts: null
    };
    remoteCars.set(id, entry);

    syncDebugHelpers(entry, scene);
    bindWheelNodes(entry);

    reorderWheelsToPhysics(entry);
    maybeLogModelWheelPoints(entry);

    applyVisualAlignment(entry);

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

        reorderWheelsToPhysics(entry);
        maybeLogModelWheelPoints(entry);

        applyVisualAlignment(entry);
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
    entry.wheelRestPositions = [];
    entry.wheelRestMeshLocalPositions = [];
    entry.visualAligned = false;
  }

  function destroyEntry(entry) {
    if (!entry) return;

    try {
      if (entry.debugBoxHelper) scene.remove(entry.debugBoxHelper);
    } catch (_) {}

    try {
      if (entry.debugColliderHelper) scene.remove(entry.debugColliderHelper);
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
      entry.targetWheelSuspension = payload.wheels.map((w) => (typeof w?.suspensionLength === 'number' ? w.suspensionLength : wheelRestLength()));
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
        const points = getPhysicsWheelConnectionPoints();
        const restLen = tuningWheelRestLength();
        for (let i = 0; i < entry.wheelNodes.length; i += 1) {
          const wheel = entry.wheelNodes[i];
          const rest = entry.wheelRestQuaternions[i];
          if (!wheel || !rest) continue;

          const steering = entry.targetWheelSteering?.[i] ?? 0;
          const rotation = entry.targetWheelRotation?.[i] ?? 0;

          steerQuat.setFromAxisAngle(Y_AXIS, steering);
          spinQuat.setFromAxisAngle(X_AXIS, rotation);
          wheel.quaternion.copy(rest).multiply(steerQuat).multiply(spinQuat);

          // Snap wheel *position* to physics wheel center (in chassis space) using connection point + suspensionLength.
          // This corrects both vertical float and X/Z drift between the model and physics.
          const p = points?.[i];
          const cx = (p && typeof p.x === 'number') ? p.x : (i % 2 === 0 ? -1 : 1);
          const cy = (p && typeof p.y === 'number') ? p.y : tuningWheelConnectionY();
          const cz = (p && typeof p.z === 'number') ? p.z : (i < 2 ? -1.5 : 1.5);
          const currentLen = entry.targetWheelSuspension?.[i];
          const suspLen = (typeof currentLen === 'number' && Number.isFinite(currentLen)) ? currentLen : restLen;
          tmpWheelPos.set(cx, cy, cz).addScaledVector(WHEEL_DIRECTION_LOCAL, suspLen);

          entry.mesh.updateMatrixWorld(true);
          tmpDesiredWorld.copy(tmpWheelPos).applyMatrix4(entry.mesh.matrixWorld);
          wheel.parent.updateMatrixWorld(true);
          wheel.position.copy(wheel.parent.worldToLocal(tmpDesiredWorld));
        }
      }

      if (debug && entry.debugBoxHelper) {
        entry.debugBoxHelper.box.setFromObject(entry.mesh);
        entry.debugBoxHelper.updateMatrixWorld(true);
      }

      if (debug && entry.debugColliderHelper) {
        // Collider helper is parented to the mesh; keep it in local space to avoid double-transform.
        entry.debugColliderHelper.position.set(0, 0, 0);
        entry.debugColliderHelper.quaternion.identity();
        entry.debugColliderHelper.scale.set(CHASSIS_HALF_EXTENTS.x * 2, CHASSIS_HALF_EXTENTS.y * 2, CHASSIS_HALF_EXTENTS.z * 2);
        entry.debugColliderHelper.updateMatrixWorld(true);
      }

      if (debug && entry.debugWheelRays) {
        // Rapier vehicle wheels are raycast-based; visualize suspension rays using server-reported suspensionLength.
        const rest = tuningWheelRestLength();
        const radius = tuningWheelRadius();
        const connY = tuningWheelConnectionY();
        const geom = entry.debugWheelRays.geometry;
        const posAttr = geom.getAttribute('position');
        const positions = posAttr.array;

        const contactsGeom = entry.debugWheelContacts?.geometry;
        const contactsAttr = contactsGeom ? contactsGeom.getAttribute('position') : null;
        const contacts = contactsAttr ? contactsAttr.array : null;

        const points = getPhysicsWheelConnectionPoints();
        for (let i = 0; i < 4; i += 1) {
          const p = points?.[i];
          const x = (p && typeof p.x === 'number') ? p.x : (i % 2 === 0 ? -1 : 1);
          const z = (p && typeof p.z === 'number') ? p.z : (i < 2 ? -1.5 : 1.5);
          const cy = (p && typeof p.y === 'number') ? p.y : connY;
          const suspension = entry.targetWheelSuspension?.[i] ?? rest;
          const len = Math.max(0, suspension + radius);
          const endX = x + WHEEL_DIRECTION_LOCAL.x * len;
          const endY = cy + WHEEL_DIRECTION_LOCAL.y * len;
          const endZ = z + WHEEL_DIRECTION_LOCAL.z * len;

          const base = i * 6;
          positions[base + 0] = x;
          positions[base + 1] = cy;
          positions[base + 2] = z;
          positions[base + 3] = endX;
          positions[base + 4] = endY;
          positions[base + 5] = endZ;

          if (contacts) {
            const p = i * 3;
            contacts[p + 0] = endX;
            contacts[p + 1] = endY;
            contacts[p + 2] = endZ;
          }
        }
        posAttr.needsUpdate = true;
        geom.computeBoundingSphere();
        entry.debugWheelRays.updateMatrixWorld(true);

        if (contactsAttr) {
          contactsAttr.needsUpdate = true;
          contactsGeom.computeBoundingSphere();
          entry.debugWheelContacts.updateMatrixWorld(true);
        }
      }
    });
  }

  return {
    handleRemoteState,
    handleRemoteBatch,
    handleRemoteSpawn,
    handleRemoteDespawn,
    handleStateSnapshot,
    setVehicleTuning: (tuning) => {
      SERVER_TUNING = tuning && typeof tuning === 'object' ? tuning : null;

      // Re-align any already-spawned cars once we know the authoritative tuning.
      remoteCars.forEach((entry) => {
        bindWheelNodes(entry);
        reorderWheelsToPhysics(entry);
        maybeLogModelWheelPoints(entry);
        applyVisualAlignment(entry);
      });
    },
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

    const visual = clone(root);
    visual.name = VISUAL_ROOT_NAME;

    const bodyGroup = new THREE.Group();
    bodyGroup.add(visual);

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

  // Collider helper is attached to the mesh so it gets removed on mesh replacement.
  // This shows the *physics chassis collider* dimensions/orientation.
  const existingCollider = entry.mesh.getObjectByName(DEBUG_COLLIDER_NAME);
  if (existingCollider) {
    existingCollider.position.set(0, 0, 0);
    existingCollider.quaternion.identity();
    existingCollider.scale.set(CHASSIS_HALF_EXTENTS.x * 2, CHASSIS_HALF_EXTENTS.y * 2, CHASSIS_HALF_EXTENTS.z * 2);
    entry.debugColliderHelper = existingCollider;
  } else {
    const colliderHelper = new THREE.LineSegments(SHARED_COLLIDER_EDGES, SHARED_COLLIDER_MATERIAL);
    colliderHelper.name = DEBUG_COLLIDER_NAME;
    colliderHelper.renderOrder = 2;
    colliderHelper.frustumCulled = false;
    colliderHelper.position.set(0, 0, 0);
    colliderHelper.quaternion.identity();
    colliderHelper.scale.set(CHASSIS_HALF_EXTENTS.x * 2, CHASSIS_HALF_EXTENTS.y * 2, CHASSIS_HALF_EXTENTS.z * 2);
    entry.mesh.add(colliderHelper);
    entry.debugColliderHelper = colliderHelper;
  }

  const existingWheelRays = entry.mesh.getObjectByName(DEBUG_WHEEL_RAYS_NAME);
  if (existingWheelRays) {
    entry.debugWheelRays = existingWheelRays;
  } else {
    const geometry = new THREE.BufferGeometry();
    // 4 segments, 2 points each => 8 vertices => 24 floats
    const positions = new Float32Array(4 * 2 * 3);
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const rays = new THREE.LineSegments(geometry, SHARED_WHEEL_RAY_MATERIAL);
    rays.name = DEBUG_WHEEL_RAYS_NAME;
    rays.renderOrder = 2;
    rays.frustumCulled = false;
    rays.position.set(0, 0, 0);
    rays.quaternion.identity();
    rays.scale.set(1, 1, 1);
    entry.mesh.add(rays);
    entry.debugWheelRays = rays;
  }

  const existingContacts = entry.mesh.getObjectByName(DEBUG_WHEEL_CONTACTS_NAME);
  if (existingContacts) {
    entry.debugWheelContacts = existingContacts;
  } else {
    const geometry = new THREE.BufferGeometry();
    const positions = new Float32Array(4 * 3);
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const points = new THREE.Points(geometry, SHARED_WHEEL_CONTACT_MATERIAL);
    points.name = DEBUG_WHEEL_CONTACTS_NAME;
    points.renderOrder = 2;
    points.frustumCulled = false;
    points.position.set(0, 0, 0);
    points.quaternion.identity();
    points.scale.set(1, 1, 1);
    entry.mesh.add(points);
    entry.debugWheelContacts = points;
  }
}

function getDebugFlag() {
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
  entry.wheelRestPositions = wheelNodes.map((w) => w.position.clone());

  // Capture each wheel’s rest position in chassis-local space (relative to entry.mesh root).
  entry.mesh.updateMatrixWorld(true);
  const meshInv = new THREE.Matrix4().copy(entry.mesh.matrixWorld).invert();
  const worldPos = new THREE.Vector3();
  const localPos = new THREE.Vector3();
  entry.wheelRestMeshLocalPositions = wheelNodes.map((w) => {
    w.updateMatrixWorld(true);
    worldPos.setFromMatrixPosition(w.matrixWorld);
    localPos.copy(worldPos).applyMatrix4(meshInv);
    return localPos.clone();
  });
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