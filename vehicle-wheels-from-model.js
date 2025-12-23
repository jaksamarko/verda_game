const { NodeIO, getBounds } = require('@gltf-transform/core');

async function readWheelConnectionPointsFromModel({ modelPath, suspensionRestLength, debugLogWheels = false }) {
  try {
    const io = new NodeIO();
    const doc = await io.read(modelPath);
    const root = doc.getRoot();
    const scenes = root.listScenes();
    if (!scenes.length) return null;
    const scene = scenes[0];

    // Center model to origin using mesh bounds center.
    const bounds = getBounds(scene);
    const center = [
      (bounds.min[0] + bounds.max[0]) / 2,
      (bounds.min[1] + bounds.max[1]) / 2,
      (bounds.min[2] + bounds.max[2]) / 2
    ];

    const wheelCandidates = [];

    const visit = (node) => {
      if (!node) return;
      const name = String(node.getName() || '');
      const lower = name.toLowerCase();

      if (lower.startsWith('wheel')) {
        let p;
        if (typeof node.getWorldMatrix === 'function') {
          const m = node.getWorldMatrix();
          p = [m[12], m[13], m[14]];
        } else {
          p = node.getWorldTranslation();
        }

        const x = p[0] - center[0];
        const y = p[1] - center[1];
        const z = p[2] - center[2];
        wheelCandidates.push({ name, lower, x, y, z });
      }

      if (typeof node.listChildren === 'function') {
        const children = node.listChildren();
        for (const child of children) visit(child);
      }
    };

    scene.listChildren().forEach(visit);

    if (debugLogWheels) {
      // eslint-disable-next-line no-console
      console.log(
        '[physics-server] wheel candidates from model:',
        wheelCandidates
          .slice()
          .sort((a, b) => a.name.localeCompare(b.name))
          .map((w) => ({ name: w.name, x: Number(w.x.toFixed(4)), y: Number(w.y.toFixed(4)), z: Number(w.z.toFixed(4)) }))
      );

      if (wheelCandidates.length < 4) {
        // eslint-disable-next-line no-console
        console.warn('[physics-server] Not enough wheel candidates in model:', wheelCandidates.length);
        return null;
      }
    }

    // Choose the best 4 wheels. Prefer those with explicit front/rear + left/right.
    const score = (w) => {
      let s = 0;
      if (w.lower.includes('front')) s += 2;
      if (w.lower.includes('rear') || w.lower.includes('back')) s += 2;
      if (w.lower.includes('left')) s += 1;
      if (w.lower.includes('right')) s += 1;
      return s;
    };

    const wheels = wheelCandidates
      .slice()
      .sort((a, b) => score(b) - score(a))
      .slice(0, 12);

    const classify = (w) => {
      const isLeft = w.lower.includes('left') ? true : w.lower.includes('right') ? false : w.x < 0;
      const isFront = w.lower.includes('front') ? true : (w.lower.includes('rear') || w.lower.includes('back')) ? false : w.z < 0;
      if (isFront && isLeft) return 0; // FL
      if (isFront && !isLeft) return 1; // FR
      if (!isFront && isLeft) return 2; // RL
      return 3; // RR
    };

    const selected = new Array(4).fill(null);
    for (const w of wheels) {
      const idx = classify(w);
      if (!selected[idx]) selected[idx] = w;
    }

    if (selected.some((v) => !v)) {
      if (debugLogWheels) {
        // eslint-disable-next-line no-console
        console.warn('[physics-server] Failed to classify 4 wheels. Selected:', selected);
      }
      return null;
    }

    // connectionPoint = wheelCenter + (0, suspensionRestLength, 0)
    const points = selected.map((w) => ({ x: w.x, y: w.y + suspensionRestLength, z: w.z }));

    if (debugLogWheels) {
      // eslint-disable-next-line no-console
      console.log('[physics-server] derived wheel connection points from model:', points);
    }

    return points;
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn('[physics-server] Failed to derive wheel points from model', err && err.message ? err.message : err);
    return null;
  }
}

module.exports = { readWheelConnectionPointsFromModel };
