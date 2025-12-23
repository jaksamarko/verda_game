const fs = require('fs/promises');
const path = require('path');
const { NodeIO, getBounds } = require('@gltf-transform/core');
const vec3 = require('gl-matrix/vec3');

const MAP_ASSETS_DIR = path.join(__dirname, 'public', 'assets', 'maps');
const OBJECT_ASSETS_DIR = path.join(__dirname, 'public', 'assets', 'objects');
const CLIENT_ENV_PATH = path.join(__dirname, 'public', 'env.json');
const VALID_MAP_EXTENSIONS = new Set(['.glb', '.gltf']);

const { createEnv } = require('./server-env');
const env = createEnv({ clientEnvPath: CLIENT_ENV_PATH });

const DEFAULT_MAP_FILE = String(env.value('DEFAULT_MAP', env.value('MAP_FILE', '')) || '').trim();
const MAP_OBJECT_COLORMAP_URL = String(env.value('MAP_OBJECT_COLORMAP_URL', '') || '').trim();

const MAP_SCALE = readMapScale();

function readMapScale() {
  const fromEnv = env.number('MAP_SCALE', NaN);
  if (Number.isFinite(fromEnv) && fromEnv > 0) return fromEnv;

  try {
    // Keep server colliders consistent with client-side map rendering.
    // Client reads `public/env.json` via fetch; server can mirror that value here.
    // eslint-disable-next-line global-require, import/no-dynamic-require
    const envJson = require(CLIENT_ENV_PATH);
    const raw = envJson?.MAP_SCALE;
    const num = typeof raw === 'number' ? raw : Number.parseFloat(String(raw));
    if (Number.isFinite(num) && num > 0) return num;
  } catch (_) {}

  return 1;
}

const io = new NodeIO();
let catalog = [];
const objectBoundsCache = new Map();

async function loadMapCatalog() {
  catalog = [];
  const files = await listMapFiles();
  for (const fileName of files) {
    const map = await loadMapFile(fileName);
    if (map) catalog.push(map);
  }
  return catalog;
}

async function listMapFiles() {
  try {
    const entries = await fs.readdir(MAP_ASSETS_DIR);
    return entries
      .filter((entry) => VALID_MAP_EXTENSIONS.has(path.extname(entry).toLowerCase()))
      .sort();
  } catch (err) {
    console.warn('[MapService] Could not read maps directory', err.message);
    return [];
  }
}

async function loadMapFile(fileName) {
  const filePath = path.join(MAP_ASSETS_DIR, fileName);
  try {
    const document = await io.read(filePath);
    const root = document.getRoot();
    const mapNodes = getRootNodes(root);
    if (!mapNodes.length) {
      console.warn(`[MapService] No root nodes found in ${fileName}`);
      return null;
    }

    const nodes = [];
    for (let index = 0; index < mapNodes.length; index += 1) {
      const node = mapNodes[index];
      const name = node.getName() || `node-${index}`;
      const baseName = normalizeObjectName(name);
      const position = toArray(node.getTranslation(), [0, 0, 0]);
      const quaternion = toArray(node.getRotation(), [0, 0, 0, 1]);
      const scale = toArray(node.getScale(), [1, 1, 1]);
      const bounds = await resolveObjectBounds(baseName);
      nodes.push({ name, baseName, position, quaternion, scale, bounds });
    }

    return { map: fileName, nodes };
  } catch (err) {
    console.warn(`[MapService] Failed to load map ${fileName}`, err.message);
    return null;
  }
}

function getRootNodes(root) {
  const scenes = root.listScenes();
  if (scenes.length) {
    return scenes[0].listChildren();
  }
  return root.listNodes().filter((node) => !node.getParent());
}

function normalizeObjectName(name) {
  if (!name) return '';
  const trimmed = name.trim();
  // Blender-style duplicate naming: "foo.001", "foo.002", etc.
  // Also handle "foo 1" style duplicates.
  let cleaned = trimmed.replace(/\.\d{3}$/, '');
  cleaned = cleaned.replace(/\s+\d+$/, '');
  return cleaned || trimmed;
}

function toArray(source, fallback) {
  if (Array.isArray(source)) {
    return source.slice(0, fallback.length);
  }
  if (source && typeof source.length === 'number') {
    const result = new Array(fallback.length);
    for (let i = 0; i < fallback.length; i += 1) {
      const value = source[i];
      result[i] = typeof value === 'number' ? value : fallback[i];
    }
    return result;
  }
  return fallback.slice();
}

async function resolveObjectBounds(baseName) {
  if (!baseName) return null;
  if (objectBoundsCache.has(baseName)) return objectBoundsCache.get(baseName);
  const objectPath = path.join(OBJECT_ASSETS_DIR, `${baseName}.glb`);
  try {
    const document = await io.read(objectPath);
    const root = document.getRoot();
    const scenes = root.listScenes();
    if (!scenes.length) {
      objectBoundsCache.set(baseName, null);
      return null;
    }
    const bounds = getBounds(scenes[0]);
    if (!isFiniteBounds(bounds)) {
      objectBoundsCache.set(baseName, null);
      return null;
    }
    const center = bounds.min.map((value, idx) => (value + bounds.max[idx]) / 2);
    const halfExtents = bounds.min.map((value, idx) => Math.max((bounds.max[idx] - value) / 2, 0));
    const info = { center, halfExtents };
    objectBoundsCache.set(baseName, info);
    return info;
  } catch (err) {
    console.warn(`[MapService] Could not load object ${baseName} for bounds`, err.message);
    objectBoundsCache.set(baseName, null);
    return null;
  }
}

function isFiniteBounds(bounds) {
  if (!bounds) return false;
  return bounds.min.every(Number.isFinite) && bounds.max.every(Number.isFinite);
}

function getDefaultMap() {
  if (!catalog.length) return null;

  if (DEFAULT_MAP_FILE) {
    const normalized = DEFAULT_MAP_FILE.replace(/^[./\\]+/, '');
    const found = catalog.find((m) => m?.map === normalized);
    if (found) return found;

    // Helpful warning during development if the env var points to a missing file.
    console.warn(`[MapService] DEFAULT_MAP not found in catalog: ${DEFAULT_MAP_FILE}. Falling back to first available map.`);
  }

  return catalog[0];
}

function getClientMapPayload() {
  const map = getDefaultMap();
  if (!map) return null;
  return {
    scale: MAP_SCALE,
    ...(MAP_OBJECT_COLORMAP_URL ? { objectTextures: { map: MAP_OBJECT_COLORMAP_URL } } : {}),
    map: map.map,
    nodes: map.nodes.map((node) => ({
      name: node.name,
      baseName: node.baseName,
      position: node.position.slice(),
      quaternion: node.quaternion.slice(),
      scale: node.scale.slice(),
      // Include bounds so the client can draw collision debug helpers.
      // Matches what `applyColliders()` uses.
      ...(node.bounds ? { bounds: { center: node.bounds.center.slice(), halfExtents: node.bounds.halfExtents.slice() } } : {})
    }))
  };
}

function applyColliders(world, RAPIER) {
  const map = getDefaultMap();
  if (!map) return [];

  const colliders = [];
  map.nodes.forEach((node) => {
    if (!node.bounds) return;
    const { center, halfExtents } = node.bounds;
    if (!halfExtents.some((value) => Number.isFinite(value))) return;

    const scale = node.scale.map((value) => Number.isFinite(value) ? Math.abs(value) || 1 : 1);
    const worldScale = scale.map((value) => value * MAP_SCALE);

    const scaledExtents = halfExtents.map((value, idx) => value * (worldScale[idx] || 1));
    const safeExtents = scaledExtents.map((value) => Math.max(value, 0.01));
    const scaledCenter = center.map((value, idx) => value * (worldScale[idx] || 1));
    const rotatedCenter = vec3.create();
    vec3.transformQuat(rotatedCenter, scaledCenter, node.quaternion);

    const position = node.position.map((value, idx) => value * MAP_SCALE + rotatedCenter[idx]);
    const quaternion = node.quaternion;
    if (!quaternion || quaternion.length !== 4) return;

    const colliderDesc = RAPIER.ColliderDesc.cuboid(safeExtents[0], safeExtents[1], safeExtents[2])
      .setTranslation(position[0], position[1], position[2])
      .setRotation(new RAPIER.Quaternion(quaternion[0], quaternion[1], quaternion[2], quaternion[3]))
      .setFriction(1.5)
      .setRestitution(0.0);
    const collider = world.createCollider(colliderDesc);
    colliders.push(collider);
  });

  return colliders;
}

module.exports = {
  loadMapCatalog,
  getClientMapPayload,
  applyColliders,
  getDefaultMap
};
