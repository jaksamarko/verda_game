import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import Stats from 'three/addons/libs/stats.module.js';

export function setupScene() {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0xbfd1e5);

  const camera = new THREE.PerspectiveCamera(60, window.innerWidth / window.innerHeight, 0.1, 100);
  camera.position.set(0, 4, 10);

  const ambient = new THREE.HemisphereLight(0x555555, 0xffffff);
  scene.add(ambient);

  const light = new THREE.DirectionalLight(0xffffff, 4);
  light.position.set(0, 12.5, 12.5);
  light.castShadow = true;
  light.shadow.radius = 3;
  light.shadow.blurSamples = 8;
  light.shadow.mapSize.width = 2048;
  light.shadow.mapSize.height = 2048;
  const size = 40;
  light.shadow.camera.left = -size;
  light.shadow.camera.right = size;
  light.shadow.camera.top = size;
  light.shadow.camera.bottom = -size;
  light.shadow.camera.near = 1;
  light.shadow.camera.far = 50;
  light.shadow.bias = -0.0005; // help reduce shadow acne banding
  light.shadow.normalBias = 0.03; // push receiver depth slightly for cleaner contact shadows
  scene.add(light);

  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(window.devicePixelRatio);
  renderer.setSize(window.innerWidth, window.innerHeight);
  if ('outputColorSpace' in renderer) {
    renderer.outputColorSpace = THREE.SRGBColorSpace;
  } else {
    renderer.outputEncoding = THREE.sRGBEncoding;
  }
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.0;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  document.body.appendChild(renderer.domElement);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target = new THREE.Vector3(0, 2, 0);
  controls.update();

  const stats = new Stats();
  document.body.appendChild(stats.dom);

  const groundGeometry = new THREE.BoxGeometry(100, 0.5, 100);
  const groundMaterial = new THREE.MeshStandardMaterial({ color: 0xffffff });
  const ground = new THREE.Mesh(groundGeometry, groundMaterial);
  ground.receiveShadow = true;
  ground.position.set(0, -0.25, -20);
  ground.userData.physics = { mass: 0 };
  scene.add(ground);

  new THREE.TextureLoader().load('https://threejs.org/examples/textures/grid.png', (texture) => {
    texture.wrapS = THREE.RepeatWrapping;
    texture.wrapT = THREE.RepeatWrapping;
    texture.repeat.set(80, 80);
    ground.material.map = texture;
    ground.material.needsUpdate = true;
  });

  addRamps(scene);

  return { scene, camera, renderer, controls, stats };
}

function addRamps(scene) {
  const rampGeometry = new THREE.BoxGeometry(8, 1, 8);
  const rampMaterial = new THREE.MeshStandardMaterial({ color: 0xdddddd });

  const ramp1 = new THREE.Mesh(rampGeometry, rampMaterial);
  ramp1.position.set(-6, -0.25, -8);
  ramp1.rotation.x = -Math.PI * 0.2;
  ramp1.castShadow = true;
  ramp1.receiveShadow = true;
  ramp1.userData.physics = { mass: 0 };
  scene.add(ramp1);

  const ramp2 = ramp1.clone();
  ramp2.position.set(6, -0.25, -12);
  ramp2.rotation.x = -Math.PI * 0.25;
  scene.add(ramp2);
}
