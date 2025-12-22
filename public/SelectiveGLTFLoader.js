import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { clone } from 'three/addons/utils/SkeletonUtils.js';

// Loads GLB assets from /assets and can optionally return only named sub-objects
export class SelectiveGLTFLoader {
  constructor(basePath = '/assets/') {
    this.loader = new GLTFLoader();
    this.basePath = basePath.endsWith('/') ? basePath : `${basePath}/`;
    this.textureLoader = new THREE.TextureLoader();
  }

  async load(fileName, parts = [], options = {}) {
    // Support signature load(fileName, options)
    if (!Array.isArray(parts) && typeof parts === 'object') {
      options = parts;
      parts = [];
    }

    const opts = {
      debugOutlines: getDebugFlag(),
      outlineColor: 0xff00ff,
      outlineOpacity: 0.6,
      addBoxHelper: false,
      textures: null,
      ...options
    };

    const texturesPromise = this._loadTextures(opts.textures);

    return new Promise((resolve, reject) => {
      this.loader.setPath(this.basePath);
      this.loader.load(
        fileName,
        async (gltf) => {
          const root = gltf.scene || new THREE.Group();
          const textures = await texturesPromise;
          this._applyTextures(root, textures);

          const build = () => {
            if (!Array.isArray(parts) || parts.length === 0) {
              const result = clone(root);
              attachDebugHelpers(result, opts);
              return result;
            }

            const selection = new THREE.Group();
            parts.forEach((name) => {
              const found = root.getObjectByName(name);
              if (found) {
                selection.add(clone(found));
              } else {
                console.warn(`[SelectiveGLTFLoader] Part "${name}" not found in ${fileName}`);
              }
            });
            attachDebugHelpers(selection, opts);
            return selection;
          };

          resolve(build());
        },
        undefined,
        (error) => reject(error)
      );
    });
  }
}

function attachDebugHelpers(root, opts) {
  if (opts.debugOutlines) {
    addDebugOutlines(root, opts);
  }
  if (opts.addBoxHelper) {
    const helper = new THREE.BoxHelper(root, opts.outlineColor);
    root.add(helper);
  }
}

function getDebugFlag() {
  try {
    if (typeof process !== 'undefined' && process.env && typeof process.env.DEBUG === 'string') {
      return process.env.DEBUG.toLowerCase() === 'true';
    }
  } catch (_) {}
  try {
    if (typeof window !== 'undefined' && typeof window.DEBUG === 'boolean') {
      return window.DEBUG;
    }
  } catch (_) {}
  return false;
}

function addDebugOutlines(root, opts) {
  const color = opts.outlineColor;
  root.traverse((obj) => {
    if (!obj.isMesh || !obj.geometry) return;
    const edges = new THREE.EdgesGeometry(obj.geometry, 40);
    const line = new THREE.LineSegments(
      edges,
      new THREE.LineBasicMaterial({
        color,
        transparent: true,
        opacity: opts.outlineOpacity
      })
    );
    line.matrixAutoUpdate = true;
    obj.add(line);
  });
}

SelectiveGLTFLoader.prototype._loadTextures = async function (textureConfig) {
  if (!textureConfig || typeof textureConfig !== 'object') return null;
  const entries = Object.entries(textureConfig);
  if (entries.length === 0) return null;

  const result = {};
  await Promise.all(
    entries.map(async ([key, url]) => {
      if (!url) return;
      try {
        const tex = await this.textureLoader.loadAsync(url);
        if (key === 'map' || key === 'emissiveMap') {
          if ('colorSpace' in tex) tex.colorSpace = THREE.SRGBColorSpace;
          else tex.encoding = THREE.sRGBEncoding;
        }
        tex.flipY = false;
        result[key] = tex;
      } catch (err) {
        console.warn(`[SelectiveGLTFLoader] Failed to load texture ${url}`, err);
      }
    })
  );
  return entries.length ? result : null;
};

SelectiveGLTFLoader.prototype._applyTextures = function (root, textures) {
  if (!textures) return;
  root.traverse((obj) => {
    if (!obj.isMesh) return;
    const applyToMaterial = (material) => {
      const next = material ? material.clone() : new THREE.MeshStandardMaterial();
      Object.entries(textures).forEach(([key, tex]) => {
        // Only apply as a fallback — do not overwrite textures authored in the GLB.
        if (next[key] == null) next[key] = tex;
      });
      next.needsUpdate = true;
      return next;
    };

    if (Array.isArray(obj.material)) {
      obj.material = obj.material.map((m) => applyToMaterial(m));
    } else {
      obj.material = applyToMaterial(obj.material);
    }
  });
};
