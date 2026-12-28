import * as THREE from 'three';
import elevationUrl from '../map/elevation.bin?url';
import mapUrl from '../map/map.json?url';
import { SEA_LEVEL } from './config.ts';
import { FloatingOrigin } from './engine/FloatingOrigin.ts';
import { FlyCamera } from './engine/FlyCamera.ts';
import { createSky, HORIZON } from './engine/Sky.ts';
import { Sun } from './engine/Sun.ts';
import type { WorldMap } from './map/types.ts';
import { Hud } from './ui/Hud.ts';
import { listPlaces, type Place } from './ui/places.ts';
import { landPlan, usePlan } from './world/plan.ts';
import { surfaceAt } from './world/terrain.ts';
import { TileStreamer } from './world/TileStreamer.ts';

/** The scene is drawn far part first, then near, so depth stays precise from 0.4 m to 400 km. */
const NEAR = 0.4;
const MIDDLE = 1_500;
const FAR = 400_000;

const [map, elevation] = await Promise.all([
  fetch(mapUrl).then((r) => r.json() as Promise<WorldMap>),
  fetch(elevationUrl).then((r) => r.arrayBuffer()),
]);
const plan = landPlan(map, elevation);
usePlan(plan);

const canvas = document.getElementById('view') as HTMLCanvasElement;
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.autoClear = false;
renderer.info.autoReset = false;

const scene = new THREE.Scene();
scene.fog = new THREE.FogExp2(HORIZON, 0.000016);
const camera = new THREE.PerspectiveCamera(65, 1, NEAR, FAR);
const sky = createSky();
scene.add(sky, new THREE.HemisphereLight(0xcfe2ff, 0x5a5442, 1.3));

const water = new THREE.MeshLambertMaterial({ color: 0x1f5673, transparent: true, opacity: 0.85 });
const ocean = new THREE.Mesh(new THREE.PlaneGeometry(700_000, 700_000, 32, 32).rotateX(-Math.PI / 2), water);
scene.add(ocean);

const origin = new FloatingOrigin();
const sun = new Sun(renderer, scene, origin);
const tiles = new TileStreamer(plan, origin, water, Math.min(8, renderer.capabilities.getMaxAnisotropy()));
scene.add(tiles.group);

const fly = new FlyCamera(camera, canvas, origin);
const places = listPlaces(map);
function visit(place: Place): void {
  fly.teleport(place.x, place.z, surfaceAt(place.x, place.z) + place.above);
  fly.yaw = place.yaw;
  fly.pitch = place.pitch;
}
visit(places[0]);
const hud = new Hud((x, z) => fly.teleport(x, z), places, visit);

function resize(): void {
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  camera.aspect = window.innerWidth / window.innerHeight;
}
window.addEventListener('resize', resize);
resize();

function pass(near: number, far: number): void {
  camera.near = near;
  camera.far = far;
  camera.updateProjectionMatrix();
  renderer.render(scene, camera);
}

function draw(): void {
  sky.position.copy(camera.position);
  ocean.position.set(camera.position.x, SEA_LEVEL, camera.position.z);
  renderer.info.reset();
  renderer.clear();
  sky.visible = true;
  pass(MIDDLE, FAR);
  renderer.clearDepth();
  sky.visible = false;
  pass(NEAR, MIDDLE);
}

let last = performance.now();
renderer.setAnimationLoop(() => {
  const now = performance.now();
  const frameMs = now - last;
  last = now;

  fly.update(Math.min(frameMs / 1000, 0.1));
  const { x, y, z } = fly.world;
  const ground = surfaceAt(x, z);
  tiles.update(x, Math.max(0, y - ground), z);
  sun.update(x, ground, z, tiles.version);
  draw();
  hud.update(now, frameMs, fly, origin, tiles, renderer);
});

// Handles for the browser console and automated checks; not in production builds.
if (import.meta.env.DEV) Object.assign(window, { game: { fly, origin, tiles, renderer, scene, camera, draw, places, visit } });
