/* eslint-disable no-console */

// Usage:
//   node tools/inspect-gltf.js public/assets/objects/road-straight.glb
//   node tools/inspect-gltf.js public/assets/maps/first_map.glb
//
// Prints textures, referenced URIs, and material slots so you can confirm whether:
// - Textures are embedded or external (URI present)
// - Referenced external files exist next to the GLB
// - Materials have baseColor textures/factors

const fs = require('fs');
const path = require('path');
const { NodeIO } = require('@gltf-transform/core');

function fileExists(p) {
  try {
    return fs.existsSync(p);
  } catch (_) {
    return false;
  }
}

function short(v) {
  if (v == null) return null;
  if (typeof v === 'string') return v;
  if (Array.isArray(v)) return v.map((n) => (typeof n === 'number' ? Number(n.toFixed(4)) : n));
  return v;
}

async function inspectOne(filePath) {
  const abs = path.resolve(process.cwd(), filePath);
  const dir = path.dirname(abs);

  const io = new NodeIO();
  const doc = await io.read(abs);
  const root = doc.getRoot();

  const textures = root.listTextures();
  const materials = root.listMaterials();
  const wheelNodes = [];
  const scenes = root.listScenes();
  if (scenes && scenes.length) {
    const visit = (node) => {
      if (!node) return;
      const name = String(node.getName() || '');
      if (name.toLowerCase().startsWith('wheel')) wheelNodes.push(name);
      const children = node.listChildren();
      for (const c of children) visit(c);
    };
    scenes[0].listChildren().forEach(visit);
  }

  console.log(`\n== ${filePath} ==`);
  console.log(`Textures: ${textures.length}`);

  textures.forEach((tex, idx) => {
    const uri = tex.getURI();
    const mime = tex.getMimeType();
    const size = tex.getSize();
    const onDisk = uri ? path.join(dir, uri) : null;

    console.log(
      `  [${idx}] name=${JSON.stringify(tex.getName() || '')} uri=${JSON.stringify(uri)} mime=${JSON.stringify(mime)} size=${JSON.stringify(size)} ` +
        (onDisk ? `exists=${fileExists(onDisk)} (${path.relative(process.cwd(), onDisk)})` : 'exists=n/a')
    );
  });

  console.log(`Materials: ${materials.length}`);
  materials.forEach((mat, idx) => {
    const baseColorFactor = mat.getBaseColorFactor();
    const baseColorTex = mat.getBaseColorTexture();
    const mrTex = mat.getMetallicRoughnessTexture();
    const normalTex = mat.getNormalTexture();
    const emissiveTex = mat.getEmissiveTexture();

    const texUri = (t) => (t ? t.getURI() : null);

    console.log(`  [${idx}] name=${JSON.stringify(mat.getName() || '')}`);
    console.log(`       baseColorFactor=${JSON.stringify(short(baseColorFactor))}`);
    console.log(`       baseColorTexture=${JSON.stringify(texUri(baseColorTex))}`);
    console.log(`       metallicRoughnessTexture=${JSON.stringify(texUri(mrTex))}`);
    console.log(`       normalTexture=${JSON.stringify(texUri(normalTex))}`);
    console.log(`       emissiveTexture=${JSON.stringify(texUri(emissiveTex))}`);
  });

  if (wheelNodes.length) {
    const unique = Array.from(new Set(wheelNodes)).sort();
    console.log(`Wheel nodes: ${unique.length}`);
    unique.slice(0, 20).forEach((n) => console.log(`  - ${n}`));
    if (unique.length > 20) console.log(`  ... +${unique.length - 20} more`);
  }
}

async function main() {
  const files = process.argv.slice(2).filter(Boolean);
  if (!files.length) {
    console.error('Provide one or more .glb/.gltf paths relative to repo root.');
    process.exit(1);
  }

  for (const f of files) {
    try {
      // eslint-disable-next-line no-await-in-loop
      await inspectOne(f);
    } catch (err) {
      console.error(`\n== ${f} ==`);
      console.error(err && err.stack ? err.stack : String(err));
    }
  }
}

main();
