import { clone } from 'three/addons/utils/SkeletonUtils.js';
import { SelectiveGLTFLoader } from './SelectiveGLTFLoader.js';
import { getEnv } from './env.js';

const objectLoader = new SelectiveGLTFLoader('/assets/objects/');
const mapLoader = new SelectiveGLTFLoader('/assets/maps/');

// Cache template loads to:
// - prevent duplicate network requests when multiple nodes reference the same object
// - allow negative caching (store null on failure)
// Values are Promises so concurrent callers share the same in-flight request.
const templateCache = new Map();

const DEFAULT_MAP_SCALE = readMapScaleFromEnv();

function readMapScaleFromEnv() {
  const raw = getEnv('MAP_SCALE', 1);
  const num = typeof raw === 'number' ? raw : Number.parseFloat(String(raw));
  if (!Number.isFinite(num) || num <= 0) return 1;
  return num;
}

/**
 * Spawns map objects from server-provided map data.
 *
 * `mapData` shape:
 * - `{ nodes: Array<{ name, baseName, position, quaternion, scale }> }`
 */
export function createMapManager(scene, { scale = DEFAULT_MAP_SCALE } = {}) {
  let activeObjects = [];
  let activeMapRoot = null;
  let activeToken = 0;
  let currentScale = normalizeScale(scale, 1);
  let currentObjectTextures = null;

  function normalizeScale(value, fallback) {
    const num = typeof value === 'number' ? value : Number.parseFloat(String(value));
    if (!Number.isFinite(num) || num <= 0) return fallback;
    return num;
  }

  function texturesCacheKey(textures) {
    if (!textures || typeof textures !== 'object') return '';
    const entries = Object.entries(textures)
      .filter(([k, v]) => typeof k === 'string' && v)
      .sort(([a], [b]) => a.localeCompare(b));
    if (!entries.length) return '';
    return entries.map(([k, v]) => `${k}:${String(v)}`).join('|');
  }

  function getTemplate(baseName, textures = null) {
    if (!baseName) return Promise.resolve(null);

    const key = `${baseName}@@${texturesCacheKey(textures)}`;
    const existing = templateCache.get(key);
    if (existing) return existing;

    const loadPromise = objectLoader
      .load(`${baseName}.glb`, textures ? { textures } : {})
      .then((template) => template)
      .catch((err) => {
        console.warn(`[MapManager] Could not load object ${baseName}`, err);
        return null;
      });

    templateCache.set(key, loadPromise);
    return loadPromise;
  }

  function getMapTemplate(mapFile) {
    if (!mapFile) return Promise.resolve(null);

    const key = `__map__:${String(mapFile)}`;
    const existing = templateCache.get(key);
    if (existing) return existing;

    const loadPromise = mapLoader
      .load(String(mapFile))
      .then((template) => template)
      .catch((err) => {
        console.warn(`[MapManager] Could not load map GLB ${mapFile}`, err);
        return null;
      });

    templateCache.set(key, loadPromise);
    return loadPromise;
  }

  function hasRenderableMeshes(root) {
    if (!root) return false;
    let found = false;
    root.traverse((obj) => {
      if (found) return;
      if (obj && obj.isMesh) found = true;
    });
    return found;
  }

  async function spawnNode(node, token) {
    if (!node) return null;
    const textures = (node.textures && typeof node.textures === 'object') ? node.textures : currentObjectTextures;
    const template = await getTemplate(node.baseName || node.name, textures);
    if (!template || token !== activeToken) return null;
    const instance = clone(template);
    instance.name = node.name || 'map-node';
    instance.position.fromArray(node.position || [0, 0, 0]).multiplyScalar(currentScale);
    instance.quaternion.fromArray(node.quaternion || [0, 0, 0, 1]);
    if (node.scale && node.scale.length === 3) {
      instance.scale.fromArray(node.scale).multiplyScalar(currentScale);
    } else {
      instance.scale.multiplyScalar(currentScale);
    }
    instance.updateMatrixWorld(true);
    scene.add(instance);
    return instance;
  }

  function clearActive() {
    if (activeMapRoot && activeMapRoot.parent) {
      activeMapRoot.parent.remove(activeMapRoot);
    }
    activeMapRoot = null;
    activeObjects.forEach((obj) => {
      if (obj && obj.parent) {
        obj.parent.remove(obj);
      }
    });
    activeObjects = [];
  }

  async function rebuildMap(mapData) {
    activeToken += 1;
    const token = activeToken;
    clearActive();
    if (!mapData || !Array.isArray(mapData.nodes)) return;

    // Prefer authoritative server-provided scale (sent with map-data).
    // Fallbacks: constructor option -> env default -> 1.
    currentScale = normalizeScale(mapData.scale, currentScale);

    // Optional texture overrides sent by server.
    // Example: { objectTextures: { map: '/assets/maps/Textures/colormap.png' } }
    currentObjectTextures = (mapData.objectTextures && typeof mapData.objectTextures === 'object') ? mapData.objectTextures : null;

    // Prefer loading the full map GLB (e.g. map_1.glb) as a single renderable scene.
    // If the map GLB contains no meshes (some pipelines export only empties/locators),
    // fall back to spawning individual object GLBs.
    if (mapData.map) {
      const mapTemplate = await getMapTemplate(mapData.map);
      if (token !== activeToken) return;

      if (mapTemplate && hasRenderableMeshes(mapTemplate)) {
        const instance = clone(mapTemplate);
        instance.name = `map:${mapData.map}`;
        instance.scale.multiplyScalar(currentScale);
        instance.updateMatrixWorld(true);
        scene.add(instance);
        activeMapRoot = instance;
        return;
      }
    }

    const promises = mapData.nodes.map((node) => spawnNode(node, token));
    const instances = await Promise.all(promises);
    if (token !== activeToken) {
      instances.forEach((obj) => {
        if (obj && obj.parent) obj.parent.remove(obj);
      });
      return;
    }
    activeObjects = instances.filter(Boolean);
  }

  return {
    rebuild: rebuildMap,
    dispose: clearActive
  };
}
