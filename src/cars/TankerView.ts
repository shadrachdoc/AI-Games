import * as THREE from 'three';
import type { FloatingOrigin } from '../engine/FloatingOrigin.ts';
import { pieceGeometry, pieceMaterial } from '../street/pieceMaterial.ts';
import { RIG } from '../traffic/rig.ts';
import type { Rgb } from '../world/meshBuilder.ts';
import { RIG_COLOURS } from './models.ts';
import { leaning, type Wreck } from './Tankers.ts';
import { axleShape, tractorShape, trailerShape } from './tankerShape.ts';

/** Stripe, lettering and invented company of each livery, in the order of RIG_COLOURS. */
const LIVERIES: { stripe: string; ink: string; name: string; line: string }[] = [
  { stripe: '#c22a22', ink: '#5a1420', name: 'Marlo', line: 'FUEL THAT GOES THE DISTANCE' },
  { stripe: '#1c55a8', ink: '#123468', name: 'Bluegate', line: 'PETROLEUM COMPANY' },
  { stripe: '#f2ead6', ink: '#fff6e0', name: 'Redfern', line: 'HAULING SINCE 1958' },
  { stripe: '#f0c330', ink: '#f7e9a8', name: 'Greenway', line: 'BIOFUELS' },
  { stripe: '#d88a1e', ink: '#f0b450', name: 'Night Oil', line: 'OPEN ROAD SUPPLY' },
  { stripe: '#ffffff', ink: '#ffffff', name: 'Kestrel', line: 'ENERGY  ·  TRANSPORT' },
];
interface Half { x: number; y: number; z: number; tx: number; tz: number; slope: number }
export interface Truck extends Half { braking: boolean; spin: number; steer: number; rig: (Half & { paint: number }) | null }
const NEAR = 55;
const FAR = 430;
const MOST = 14;

/** The sides of the tanks: clear where the paint of the tank shows. */
function liverySheet(anisotropy: number): THREE.Texture {
  const canvas = document.createElement('canvas');
  canvas.width = 4096;
  canvas.height = 1024;
  const g = canvas.getContext('2d')!;
  LIVERIES.forEach(({ stripe, ink, name, line }, i) => {
    g.save();
    g.translate((i % 4) * 1024, 768 - Math.floor(i / 4) * 256);
    g.beginPath();
    g.rect(0, 0, 1024, 256);
    g.clip();
    g.fillStyle = stripe;
    for (const [x, w] of [[90, 210], [724, 210]]) for (const [y, h] of [[96, 34], [138, 14], [160, 6]]) g.fillRect(x, y, w, h);
    for (const x of [58, 966]) {
      g.beginPath();
      // A drop of fuel at either end.
      g.moveTo(x, 62);
      g.bezierCurveTo(x + 12, 96, x + 34, 116, x + 34, 142);
      g.arc(x, 142, 34, 0, Math.PI);
      g.bezierCurveTo(x - 34, 116, x - 12, 96, x, 62);
      g.fill();
    }
    g.fillStyle = ink;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.font = 'italic bold 118px "Trebuchet MS", sans-serif';
    g.fillText(name, 512, 122, 410);
    g.font = 'bold 27px Arial, sans-serif';
    g.fillText(line, 512, 214, 620);
    g.restore();
  });
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = anisotropy;
  return map;
}

type Part = 'tractor' | 'trailer' | 'steer' | 'twin';
interface Layer { mesh: THREE.InstancedMesh; paint: THREE.InstancedBufferAttribute }

/** Draws every tanker truck, and what is left of those that blew up. */
export class TankerView {
  readonly group = new THREE.Group();
  private readonly layers: Record<Part, Layer[]>;
  private readonly frustum = new THREE.Frustum();
  private readonly sphere = new THREE.Sphere();
  private readonly body = new THREE.Matrix4();
  private readonly local = new THREE.Matrix4();
  private readonly turn = new THREE.Matrix4();
  private readonly one = new THREE.Vector3(1, 1, 1);
  private readonly place = new THREE.Vector3();
  private readonly from = new THREE.Quaternion();
  private readonly to = new THREE.Quaternion();

  constructor(reflections: THREE.Texture, anisotropy: number) {
    const material = pieceMaterial(reflections, liverySheet(anisotropy));
    const make = (build: (fine: boolean) => ReturnType<typeof tractorShape>, each: number): Layer[] => [true, false].map((fine) => {
      const geometry = pieceGeometry(build(fine));
      const most = MOST * each;
      const paint = new THREE.InstancedBufferAttribute(new Float32Array(most * 4), 4).setUsage(THREE.DynamicDrawUsage);
      geometry.setAttribute('paint', paint);
      const mesh = new THREE.InstancedMesh(geometry, material, most);
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.frustumCulled = false;
      mesh.castShadow = mesh.receiveShadow = true;
      mesh.count = 0;
      this.group.add(mesh);
      return { mesh, paint };
    });
    this.layers = { tractor: make(tractorShape, 1), trailer: make(trailerShape, 1), steer: make((f) => axleShape(f, false), 1), twin: make((f) => axleShape(f, true), 4) };
  }

  private put(part: Part, level: number, m: THREE.Matrix4, color: Rgb, code: number): void {
    const { mesh, paint } = this.layers[part][level];
    if (mesh.count >= mesh.instanceMatrix.count) return;
    mesh.setMatrixAt(mesh.count, m);
    paint.setXYZW(mesh.count, color[0], color[1], color[2], code);
    mesh.count++;
  }

  private half(half: 'front' | 'trailer', camera: THREE.Camera, color: Rgb, code: number, spin: number, steer: number): void {
    const at = this.sphere.center.set(0, 1.5, half === 'front' ? 0 : -4.5).applyMatrix4(this.body);
    const far = at.distanceTo(camera.position);
    this.sphere.radius = half === 'front' ? 8 : 11;
    if (far > FAR || !this.frustum.intersectsSphere(this.sphere)) return;
    const level = far < NEAR ? 0 : 1;
    this.put(half === 'front' ? 'tractor' : 'trailer', level, this.body, color, code);
    const axle = (part: Part, z: number, turned: number) => {
      this.local.makeRotationY(turned).multiply(this.turn.makeRotationX(spin)).setPosition(0, RIG.wheel, z).premultiply(this.body);
      this.put(part, level, this.local, color, code);
    };
    if (half === 'front') axle('steer', RIG.steerAxle, steer);
    for (const z of half === 'front' ? RIG.driveAxles : RIG.trailerAxles) axle('twin', z, 0);
  }

  update(camera: THREE.PerspectiveCamera, origin: FloatingOrigin, cars: Truck[], tankers: { wrecks: readonly Omit<Wreck, 'body'>[] }, blend: number): void {
    this.frustum.setFromProjectionMatrix(this.local.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    const all = Object.values(this.layers).flat();
    for (const { mesh } of all) mesh.count = 0;
    for (const c of cars) {
      if (!c.rig) continue;
      const code = c.rig.paint + (c.braking ? 16 : 0);
      const paint = RIG_COLOURS[c.rig.paint];
      for (const [half, p] of [['front', c], ['trailer', c.rig]] as const) {
        this.body.compose(this.place.set(p.x - origin.x, p.y, p.z - origin.z), this.from.copy(leaning(p.tx, p.tz, p.slope) as THREE.Quaternion), this.one);
        this.half(half, camera, paint, code, c.spin, Math.max(-0.3, Math.min(0.3, c.steer)));
      }
    }
    for (const { half, before: a, now: b, turnBefore, turnNow } of tankers.wrecks) {
      this.from.copy(turnBefore as THREE.Quaternion).slerp(this.to.copy(turnNow as THREE.Quaternion), blend);
      this.place.set(a.x + (b.x - a.x) * blend - origin.x, a.y + (b.y - a.y) * blend, a.z + (b.z - a.z) * blend - origin.z);
      this.body.compose(this.place, this.from, this.one);
      this.half(half, camera, [0.3, 0.2, 0.15], 32, 0, 0.2);
    }
    for (const { mesh, paint } of all) {
      mesh.visible = mesh.count > 0;
      if (mesh.count) mesh.instanceMatrix.needsUpdate = paint.needsUpdate = true;
    }
  }
}
