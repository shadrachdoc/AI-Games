import * as THREE from 'three';
import type { CrowdView } from '../cars/CrowdView.ts';
import type { Damage } from '../cars/damage.ts';
import { CARS } from '../cars/models.ts';
import type { FloatingOrigin } from '../engine/FloatingOrigin.ts';
import type { Physics } from '../physics/Physics.ts';
import type { Status } from './Link.ts';
import { under } from './PlayerCars.ts';
import type { Player, Players, Shown } from './Players.ts';

/** Names are readable up to here, in metres. */
const NAMES = 2_500;
const FIGURES = 400;
const LIST_EVERY = 250;
/** From the eyes of somebody on foot down to the soles. */
const EYES = 1.65;

/** Everyone's own colour, far apart for players who come one after the other. */
export const colourOf = (id: number): string => `hsl(${(id * 137.5 + 45) % 360}, 85%, 62%)`;

interface Figure { group: THREE.Group; limbs: THREE.Mesh[]; walked: number; at: THREE.Vector3 | null }
interface Look { tag: HTMLElement; figure: Figure | null; spin: number }

const shared = {
  skin: new THREE.MeshStandardMaterial({ color: 0xb98465, roughness: 0.8 }),
  trousers: new THREE.MeshStandardMaterial({ color: 0x27303f, roughness: 0.9 }),
  head: new THREE.SphereGeometry(0.125, 16, 12).scale(0.9, 1.15, 1),
  body: new THREE.CapsuleGeometry(0.17, 0.36, 4, 12).scale(1.25, 1, 0.8),
  arm: new THREE.CapsuleGeometry(0.05, 0.5, 3, 8).translate(0, -0.27, 0),
  leg: new THREE.CapsuleGeometry(0.075, 0.7, 3, 8).translate(0, -0.41, 0),
};

/** A plain person in a shirt of the player's colour. Faces -Z, as the camera does. */
function makeFigure(colour: string): Figure {
  const shirt = new THREE.MeshStandardMaterial({ color: new THREE.Color(colour), roughness: 0.85 });
  const group = new THREE.Group();
  const part = (geometry: THREE.BufferGeometry, material: THREE.Material, x: number, y: number) => {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(x, y, 0);
    mesh.castShadow = mesh.receiveShadow = true;
    group.add(mesh);
    return mesh;
  };
  part(shared.head, shared.skin, 0, 1.64);
  part(shared.body, shirt, 0, 1.17);
  const limbs = [part(shared.leg, shared.trousers, 0.1, 0.9), part(shared.leg, shared.trousers, -0.1, 0.9), part(shared.arm, shirt, -0.27, 1.42), part(shared.arm, shirt, 0.27, 1.42)];
  return { group, limbs, walked: 0, at: null };
}

/** Draws the other players, everybody's name and the list of who is there. */
export class PlayersView {
  /** People on foot; the cars are drawn along with the traffic. */
  readonly group = new THREE.Group();
  private readonly players: Players;
  private readonly crowd: CrowdView;
  private readonly tags: HTMLElement;
  private readonly rows: HTMLElement;
  private readonly note: HTMLElement;
  private readonly looks = new Map<Player, Look>();
  private readonly mine: HTMLElement;
  private readonly onGo: (p: Player) => void;
  private readonly matrix = new THREE.Matrix4();
  private readonly spot = new THREE.Vector3();
  private readonly listed = new Map<Player, { row: HTMLElement; far: HTMLElement }>();
  private me: { id: number; name: string } | null = null;
  private myRow: HTMLElement | null = null;
  private nextList = 0;

  constructor(players: Players, crowd: CrowdView, onGo: (p: Player) => void) {
    this.players = players;
    this.crowd = crowd;
    this.onGo = onGo;
    this.tags = document.getElementById('tags')!;
    this.rows = document.getElementById('people')!;
    this.note = document.getElementById('link')!;
    this.mine = this.makeTag('', 0);
    this.mine.classList.add('own');
  }

  private makeTag(name: string, id: number): HTMLElement {
    const tag = document.createElement('div');
    tag.className = 'tag';
    tag.textContent = name;
    tag.style.setProperty('--colour', colourOf(id));
    tag.hidden = true;
    this.tags.append(tag);
    return tag;
  }

  private makeRow(name: string, id: number): { row: HTMLElement; far: HTMLElement } {
    const row = document.createElement('li');
    const [dot, label, far] = ['i', 'b', 'span'].map((t) => document.createElement(t));
    dot.style.background = colourOf(id);
    label.textContent = label.title = name;
    row.append(dot, label, far);
    return { row, far };
  }

  /** Who the player at this computer is. */
  called(id: number, name: string): void {
    this.me = { id, name };
    this.mine.textContent = name;
    this.mine.style.setProperty('--colour', colourOf(id));
    this.myRow?.remove();
    const { row, far } = this.makeRow(name, id);
    far.textContent = 'you';
    this.myRow = row;
    this.rows.prepend(row);
    document.getElementById('players')!.hidden = false;
  }

  status(s: Status): void {
    this.note.textContent = { alone: 'No game server found: you are playing alone.', joined: '', lost: 'Connection lost. Trying again…' }[s];
    this.note.hidden = s === 'joined';
  }

  /** Between begin() and end() of the crowd. */
  update(dt: number, now: number, origin: FloatingOrigin): void {
    this.drop();
    this.draw(dt, origin, [...this.players.all.values()].map((player) => ({ of: player, s: player.shown(now), damage: player.damage })));
  }

  /** The same for given places, such as those of an earlier moment. */
  draw(dt: number, origin: FloatingOrigin, people: { of: Player; s: Shown | null; damage: Damage }[]): void {
    for (const { figure } of this.looks.values()) if (figure) figure.group.visible = false;
    for (const { of: player, s, damage } of people) {
      let look = this.looks.get(player);
      if (!look) this.looks.set(player, (look = { tag: this.makeTag(player.name, player.id), figure: null, spin: 0 }));
      if (s?.car) this.drawCar(damage, s.car, look, dt, origin);
      this.drawFigure(player, s, look, dt, origin);
    }
  }

  private drawCar(damage: Damage, car: NonNullable<Shown['car']>, look: Look, dt: number, origin: FloatingOrigin): void {
    const { q, v } = car;
    const p = under(car);
    const speed = v.x * 2 * (q.x * q.z + q.w * q.y) + v.y * 2 * (q.y * q.z - q.w * q.x) + v.z * (1 - 2 * (q.x * q.x + q.y * q.y));
    look.spin = (look.spin + (speed * dt) / CARS[car.model].hubs[0][1]) % (Math.PI * 2);
    this.matrix.makeRotationFromQuaternion(new THREE.Quaternion(q.x, q.y, q.z, q.w)).setPosition(p.x - origin.x, p.y, p.z - origin.z);
    this.crowd.put(car.model, car.paint, this.matrix.elements, Number(car.brake), Number(car.reverse), look.spin, car.steer, damage);
  }

  private drawFigure(player: Player, s: Shown | null, look: Look, dt: number, origin: FloatingOrigin): void {
    if (s?.mode !== 'walk') {
      if (look.figure) look.figure.group.visible = false;
      return;
    }
    if (!look.figure) this.group.add((look.figure = makeFigure(colourOf(player.id))).group);
    const { figure } = look;
    const [x, z] = [s.p.x - origin.x, s.p.z - origin.z];
    figure.group.visible = true;
    figure.group.position.set(x, s.p.y - EYES, z);
    figure.group.rotation.y = s.yaw;
    const at = new THREE.Vector3(s.p.x, 0, s.p.z);
    const pace = figure.at && dt > 0 ? Math.min(9, figure.at.distanceTo(at) / dt) : 0;
    figure.at = at;
    figure.walked += pace * dt;
    const swing = Math.sin(figure.walked * 4.2) * Math.min(0.75, pace * 0.2);
    figure.limbs.forEach((l, i) => { l.rotation.x = i % 2 ? -swing : swing; });
  }

  /** Forgets those who left. */
  private drop(): void {
    for (const [player, look] of this.looks) {
      if (this.players.all.get(player.id) === player) continue;
      look.tag.remove();
      if (look.figure) {
        this.group.remove(look.figure.group);
        (look.figure.limbs[2].material as THREE.Material).dispose();
      }
      this.looks.delete(player);
      this.listed.get(player)?.row.remove();
      this.listed.delete(player);
    }
  }

  /** Puts the names where they belong, once the camera stands. */
  label(now: number, camera: THREE.PerspectiveCamera, origin: FloatingOrigin, physics: Physics, eye: { x: number; y: number; z: number }): void {
    const [wide, high] = [window.innerWidth, window.innerHeight];
    const place = (tag: HTMLElement, x: number, y: number, z: number) => {
      this.spot.set(x - origin.x, y, z - origin.z).applyMatrix4(camera.matrixWorldInverse);
      const far = this.spot.length();
      const ahead = this.spot.z < -0.5;
      this.spot.applyMatrix4(camera.projectionMatrix);
      const show = ahead && far < NAMES && Math.abs(this.spot.x) < 1.1 && Math.abs(this.spot.y) < 1.1;
      tag.hidden = !show;
      if (!show) return;
      const size = Math.min(1, Math.max(0.5, 1.12 - Math.log10(Math.max(1, far / 10)) * 0.35));
      tag.style.transform = `translate(${(((this.spot.x + 1) / 2) * wide).toFixed(1)}px, ${(((1 - this.spot.y) / 2) * high).toFixed(1)}px) translate(-50%, -100%) scale(${size.toFixed(3)})`;
      tag.style.zIndex = String(Math.max(1, 5_000 - Math.round(far)));
    };
    for (const [player, look] of this.looks) {
      const s = player.shown(now);
      if (!s) look.tag.hidden = true;
      else if (s.mode === 'drive' && s.car) place(look.tag, s.car.p.x, s.car.p.y + CARS[s.car.model].max[1] - 0.25 + 0.55, s.car.p.z);
      else place(look.tag, s.p.x, s.p.y + (s.mode === 'walk' && Math.hypot(s.p.x - eye.x, s.p.z - eye.z) < FIGURES ? 0.4 : 0.3), s.p.z);
    }
    const { car } = physics;
    if (this.me && car?.driven) {
      const p = car.at(physics.blend);
      place(this.mine, p.x, p.y + CARS[car.model].max[1] - 0.25 + 0.55, p.z);
    } else this.mine.hidden = true;
    if (now >= this.nextList) {
      this.nextList = now + LIST_EVERY;
      this.list(eye);
    }
  }

  private list(eye: { x: number; y: number; z: number }): void {
    for (const player of this.players.all.values()) {
      let entry = this.listed.get(player);
      if (!entry) {
        entry = this.makeRow(player.name, player.id);
        const go = document.createElement('button');
        go.textContent = 'Go';
        go.title = `Go to ${player.name}`;
        go.addEventListener('click', () => {
          go.blur();
          this.onGo(player);
        });
        entry.row.append(go);
        this.rows.append(entry.row);
        this.listed.set(player, entry);
      }
      const p = player.last?.p;
      const d = p ? Math.hypot(p[0] - eye.x, p[1] - eye.y, p[2] - eye.z) : 0;
      entry.far.textContent = !p ? 'joining' : d < 1_000 ? `${Math.round(d / 5) * 5} m` : `${(d / 1000).toFixed(d < 10_000 ? 1 : 0)} km`;
    }
  }
}
