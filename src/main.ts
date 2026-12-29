import * as THREE from 'three';
import elevationUrl from '../map/elevation.bin?url';
import mapUrl from '../map/map.json?url';
import { SEA_LEVEL } from './config.ts';
import { BLOCK_SEGMENTS } from './config.ts';
import { FloatingOrigin } from './engine/FloatingOrigin.ts';
import { Cinema, type Shot } from './engine/Cinema.ts';
import { FlyCamera } from './engine/FlyCamera.ts';
import { loadDaylight } from './engine/Daylight.ts';
import { Picture } from './engine/Picture.ts';
import { NEAR_DEPTHS } from './engine/shading.ts';
import { Sun } from './engine/Sun.ts';
import { CrowdView, softSpot } from './cars/CrowdView.ts';
import { CARS, CHOICES, colours, isPolice, TANKER } from './cars/models.ts';
import { lying, Tankers } from './cars/Tankers.ts';
import { TankerView, type Truck } from './cars/TankerView.ts';
import { Blast } from './effects/Blast.ts';
import { SkidMarks } from './effects/SkidMarks.ts';
import { Police } from './police/Police.ts';
import { RIG, tow } from './traffic/rig.ts';
import { Alerts } from './ui/Alerts.ts';
import { MapView } from './ui/MapView.ts';
import { Debris } from './cars/Debris.ts';
import { DriveLog, LONGEST, type LooseCar, type Moment, type Posed, STEP, type StreetCar } from './film/DriveLog.ts';
import { breathe, FILM, Film, save } from './film/encode.ts';
import { FilmBar } from './film/FilmBar.ts';
import { apart, forward, outline, StreetCars } from './cars/StreetCars.ts';
import { JOINTS } from './cars/panels.ts';
import { RIDE_ABOVE } from './physics/Car.ts';
import { CarView } from './physics/CarView.ts';
import { CrateView } from './physics/CrateView.ts';
import { plus, rotate } from './physics/crash.ts';
import { Physics, type Point } from './physics/Physics.ts';
import { roadSpot, roadUnder } from './physics/roadSpot.ts';
import type { WorldMap } from './map/types.ts';
import { Network } from './traffic/network.ts';
import { Traffic } from './traffic/Traffic.ts';
import { SignalView } from './traffic/SignalView.ts';
import { CarSounds, type Driven, type Ear, type Passing } from './sound/CarSounds.ts';
import { dull, filmSpeakers, hush, toggleSound } from './sound/speakers.ts';
import { StreetView } from './street/StreetView.ts';
import { Link } from './net/Link.ts';
import { PlayerCars } from './net/PlayerCars.ts';
import { type Player, Players } from './net/Players.ts';
import { PlayersView } from './net/PlayersView.ts';
import { type AtMessage, REPORT_EVERY } from './net/protocol.ts';
import { spotNear } from './net/spotNear.ts';
import { Hud } from './ui/Hud.ts';
import { Join } from './ui/Join.ts';
import { listPlaces, type Place } from './ui/places.ts';
import { buildTileIndex } from './world/buildTile.ts';
import { along, linesNear } from './world/lines.ts';
import { landPlan } from './world/plan.ts';
import { surfaceAt } from './world/terrain.ts';
import { GrassView } from './world/GrassView.ts';
import { TileStreamer } from './world/TileStreamer.ts';
import { useWorld } from './world/world.ts';

/** The scene is drawn in two parts, near and far, so depth stays precise from 0.4 m to 400 km. */
const NEAR = 0.4;
const MIDDLE = 1_500;
const FAR = 400_000;
const FOV = 65;

const joining = new Join();
const [map, elevation] = await Promise.all([
  fetch(mapUrl).then((r) => r.json() as Promise<WorldMap>),
  fetch(elevationUrl).then((r) => r.arrayBuffer()),
]);
const plan = landPlan(map, elevation);
useWorld(plan);

const canvas = document.getElementById('view') as HTMLCanvasElement;
const renderer = new THREE.WebGLRenderer({ canvas });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.autoClear = false;
renderer.info.autoReset = false;
const daylight = await loadDaylight(renderer);
const picture = new Picture(renderer);

const scene = new THREE.Scene();
scene.fog = new THREE.FogExp2(0xffffff, 1); // switches the haze on; see shading.ts
const camera = new THREE.PerspectiveCamera(FOV, 1, NEAR, FAR);
const sky = daylight.dome;
scene.add(sky);

const water = new THREE.MeshStandardMaterial({ color: 0x0c2f3d, roughness: 0.16, transparent: true, opacity: 0.88, envMap: daylight.reflections });
const ocean = new THREE.Mesh(new THREE.PlaneGeometry(700_000, 700_000, 32, 32).rotateX(-Math.PI / 2), water);
scene.add(ocean);

const origin = new FloatingOrigin();
const sun = new Sun(renderer, scene, origin, daylight.sun, daylight.sunlight);
const tiles = new TileStreamer(plan, origin, water, daylight.reflections, Math.min(8, renderer.capabilities.getMaxAnisotropy()));
const details = new StreetView(origin, daylight.reflections, Math.min(8, renderer.capabilities.getMaxAnisotropy()));
scene.add(tiles.group, details.group);

const physics = await Physics.create(origin, buildTileIndex(BLOCK_SEGMENTS));
const crates = new CrateView();
const { reflections } = daylight;
const crowd = new CrowdView(reflections);
const carView = new CarView(reflections, crowd);
const network = new Network(map);
const traffic = new Traffic(network);
const signals = new SignalView();
const street = new StreetCars(physics, traffic, tiles.block);
physics.afterTick.push(() => street.afterTick());
const tankers = new Tankers(physics, traffic, street);
const tankerView = new TankerView(reflections, Math.min(8, renderer.capabilities.getMaxAnisotropy()));
const grass = new GrassView(origin);
const blast = new Blast(daylight.sun, softSpot());
/** The effects being drawn: those of the game, or of the film being made. */
let effects = blast;
const marks = new SkidMarks();
let skids = marks;
/** The drive as it is being recorded. */
let log: DriveLog | null = null;
const police = new Police(physics, traffic, street, network);
const alerts = new Alerts();
const atlas = new MapView(map, plan.elevation);
const players = new Players();
const playerCars = new PlayerCars(physics, traffic, players);
const people = new PlayersView(players, crowd, goTo);
scene.add(people.group, crates.mesh, carView.group, crowd.group, signals.mesh, tankerView.group, blast.group, grass.group, marks.mesh);
const debris = new Debris(physics, ({ model, paint, damage }, part) => crowd.piece(model, paint, part, damage));
crowd.group.add(debris.group);
const sounds = new CarSounds();
debris.onClatter.push((at, force) => {
  sounds.clatter(at, force);
  log?.happened('clatter', at, force);
});
physics.onCrash.push((c) => {
  const { x, y, z } = fly.world;
  debris.add(c);
  // A heavy truck hardly feels what it does to others.
  if (c.mine && !c.rubbing && physics.car?.driven && c.force > (physics.car.model === TANKER ? 0.9 : 2)) police.report();
  if (log && c.mine && !c.rubbing && physics.car?.driven) cinema.crashed(physics.car.now, physics.car.heading, c.force);
  if (Math.hypot(c.at.x - x, c.at.y - y, c.at.z - z) > 160) return;
  if (c.rubbing) {
    log?.happened('scrape', c.at, c.speed, c.floor.y, c.force);
    blast.scrape(c.at, c.speed, c.floor.y);
    sounds.rub(c.at, c.force);
    return;
  }
  const paint = new THREE.Color(...CARS[c.car.model].paints[c.car.paint]).getHex();
  const colors = [paint, paint, 0x101112, 0x101112, 0x8a9296, 0xb9c4c8];
  blast.crash(c.at, c.push, c.speed, c.force, c.floor.y, colors);
  log?.happened('crash', c.at, c.push, c.speed, c.force, c.floor.y, colors);
  sounds.crash(c.at, c.force);
});
const roads = new Map(map.roads.map((r) => [r.id, r]));

const fly = new FlyCamera(camera, canvas, origin);
const cinema = new Cinema((from, way, max) => physics.reach(from, way, max));
tankers.onBlast.push((at, tx, tz) => {
  blast.start(at, tx, tz, fly.world);
  log?.happened('tanker', at, tx, tz);
  if (log && physics.car?.driven) cinema.exploded(at, physics.car.now);
});
const places = listPlaces(map);
/** Lands on whatever is below the camera; from high up, comes closer first so the ground there loads. */
function walk(): void {
  const { x, y, z } = fly.world;
  fly.world.y = Math.min(y, surfaceAt(x, z) + 300);
  physics.land(x, fly.world.y, z);
}
/** After a jump: stay on foot or in the car if that is how the player was travelling. */
function arrive(): void {
  if (physics.car?.driven) takeCar(true);
  else if (physics.walking) walk();
}
/** Puts the player's car in the nearest lane. */
function toLane(x: number, y: number, z: number): void {
  const spot = roadSpot(x, y, z);
  street.clear(spot);
  physics.getIn(spot);
}
/** How near the side of a car has to be to get into it, in metres. */
const TAKE = 7;
/** Metres to the side of the player's own car. */
function ownFar(): number {
  const { car } = physics;
  if (!car) return Infinity;
  const at = { ...car.now, y: car.now.y - car.ride };
  return apart(outline(car.model, at, ...forward(car.turnNow), 0, 0), fly.world);
}
/** The car the player came in stays where it is when another is taken. */
function leaveBehind(far: number): void {
  const { car } = physics;
  if (!car || far > 300) return;
  if (car.trailer) tankers.leave(car);
  else street.leave(car);
}
/** Gets into the nearest car within reach, whoever's it is; `fetch` brings the player's own to the nearest lane instead. */
function takeCar(fetch: boolean): void {
  const { x, y, z } = fly.world;
  const own = fetch ? Infinity : ownFar();
  const other = fetch ? null : street.nearest(fly.world);
  const truck = fetch ? null : tankers.nearest(fly.world, TAKE);
  const best = truck && truck.d < (other?.d ?? Infinity) ? truck : other;
  if (best && best.d < own) {
    const found = best.car;
    if ('rig' in found && found.rig) {
      const heading = ({ tx, tz }: { tx: number; tz: number }) => Math.atan2(tx, tz);
      const spot = { x: found.x, y: found.y, z: found.z, heading: heading(found), trailer: heading(found.rig) };
      const kind = { model: TANKER, paint: found.rig.paint };
      tankers.forget(found);
      leaveBehind(own);
      physics.getIn(spot, kind);
    } else {
      const { spot, ...kind } = street.take(found);
      leaveBehind(own);
      physics.getIn(spot, kind);
      if (isPolice(kind)) police.report();
    }
  } else if (own < TAKE) physics.getIn(null);
  else if (fetch) toLane(x, Math.min(y, surfaceAt(x, z) + 40), z);
  else {
    alerts.say('No car near enough. Walk up to one and press E, or press R for your own.');
    return;
  }
  fly.yaw = physics.car!.heading + Math.PI;
  fly.pitch = -0.15;
}
/** Swaps the car being driven for the next model, on the move if need be. */
function nextCar(): void {
  const car = physics.car!;
  const model = (car.model + 1) % CHOICES;
  const speed = car.body.linvel();
  const at = { x: car.now.x, y: car.now.y - car.ride, z: car.now.z, heading: car.heading };
  physics.getIn(at, { model, paint: 0 });
  physics.car!.body.setLinvel(speed, true);
}
function leaveCar(): void {
  const out = physics.getOut();
  Object.assign(fly.world, out);
  physics.land(out.x, out.y, out.z);
}
const carMatrix = new THREE.Matrix4();
const [carFrom, carTo, carSize] = [new THREE.Quaternion(), new THREE.Quaternion(), new THREE.Vector3(1, 1, 1)];
/** Hands every parked, passing and wrecked car to the crowd, for a viewer at `eye`. */
function drawCars(eye: Point, cars: readonly Omit<StreetCar, 'of'>[], loose: readonly Omit<LooseCar, 'of'>[]): void {
  crowd.begin(camera);
  const { x, y, z } = eye;
  if (y - surfaceAt(x, z) < 430) for (const p of street.parked(x, z, 430)) crowd.add(p.model, p.paint, p.x - origin.x, p.y, p.z - origin.z, p.tx, p.tz);
  for (const c of cars) if (!c.rig) crowd.add(c.model, c.paint, c.x - origin.x, c.y, c.z - origin.z, c.tx, c.tz, c.slope, Number(c.braking), 0, c.spin, c.steer);
  for (const { model, paint, damage, p, q, live } of loose) {
    carMatrix.compose(new THREE.Vector3(p.x - origin.x, p.y, p.z - origin.z), carFrom.copy(q as THREE.Quaternion), carSize);
    crowd.put(model, paint, carMatrix.elements, Number(live?.braking ?? false), 0, live?.spin ?? 0, live?.steer ?? 0, damage, live?.siren ?? false);
  }
}
/** Wrecks at the drawn moment, between the last two steps. */
function looseNow(): Omit<LooseCar, 'of'>[] {
  const wrecks = street.loose.map((l) => ({ model: l.model, paint: l.paint, damage: l.damage, ...between(l) }));
  return [...wrecks, ...police.units.map((u) => {
    const { p, q } = between(u.car);
    return { model: u.car.model, paint: u.car.paint, damage: u.car.damage, p: plus(p, rotate(q, { x: 0, y: -u.car.ride, z: 0 })), q, live: liveOf(u) };
  })];
}
/** Where something is at the drawn moment. */
function between({ before: a, now: b, turnBefore, turnNow }: { before: Point; now: Point; turnBefore: Posed['q']; turnNow: Posed['q'] }): Posed {
  const t = physics.blend;
  const { x, y, z, w } = carFrom.copy(turnBefore as THREE.Quaternion).slerp(carTo.copy(turnNow as THREE.Quaternion), t);
  return { p: { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t }, q: { x, y, z, w } };
}
const liveOf = ({ car, drive }: (typeof police.units)[number]) => ({ braking: drive.handbrake || drive.throttle < 0, spin: car.wheels[0].spin, steer: car.wheels[0].steer, siren: police.wanted || busted });

/** A truck somebody drives, as TankerView draws them. */
function truckOf(paint: number, ride: number, front: Posed, tank: Posed, rest: { braking: boolean; spin: number; steer: number }): Truck {
  return { ...lying(plus(front.p, rotate(front.q, { x: 0, y: -ride, z: 0 })), front.q), ...rest, rig: { ...lying(tank.p, tank.q), paint } };
}
/** Trucks of other players: only their front half is heard about, and the tank follows it. */
const towed = new WeakMap<object, Omit<NonNullable<Truck['rig']>, 'paint'>>();
function othersTrucks(shown: { of: object; s: ReturnType<Player['shown']> }[]): Truck[] {
  return shown.flatMap(({ of, s }) => {
    if (s?.car?.model !== TANKER) return [];
    const { p, q, brake, steer, paint, v } = s.car;
    const front = lying(plus(p, rotate(q, { x: 0, y: -RIDE_ABOVE(CARS[TANKER]), z: 0 })), q);
    const hook = { x: front.x - front.tx * RIG.coupling, y: front.y - front.slope * RIG.coupling, z: front.z - front.tz * RIG.coupling };
    let rig = towed.get(of);
    if (!rig || Math.hypot(rig.x - hook.x, rig.z - hook.z) > 8) towed.set(of, (rig = { ...hook, tx: front.tx, tz: front.tz, slope: front.slope }));
    tow(rig, hook, front.slope);
    return [{ ...front, braking: brake, spin: (performance.now() / 1000) * Math.hypot(v.x, v.z), steer, rig: { ...rig, paint } }];
  });
}
let steamDue = 0;
/** Smoke from the engines of badly hit cars nearby. */
function steam(dt: number): void {
  steamDue += dt * 14;
  if (steamDue < 1) return;
  steamDue %= 1;
  const eye = fly.world;
  const ofPlayers = [...players.all.values()].flatMap(({ damage, damaged, last }) => (last?.car && damaged >= 0 ? [{ model: damaged, damage, p: last.car.p, q: last.car.q, v: last.car.v, lift: 0 }] : []))
    .map(({ p, q, v, ...c }) => ({ ...c, now: { x: p[0], y: p[1] - 0.5, z: p[2] }, turnNow: { x: q[0], y: q[1], z: q[2], w: q[3] }, speed: { x: v[0], y: v[1], z: v[2] } }));
  const units = police.units.map(({ car }) => ({ model: car.model, damage: car.damage, now: { ...car.now, y: car.now.y - car.ride }, turnNow: car.turnNow, speed: car.body.linvel() }));
  const mine = physics.car ? [{ model: physics.car.model, damage: physics.car.damage, now: { ...physics.car.now, y: physics.car.now.y - physics.car.ride }, turnNow: physics.car.turnNow, speed: physics.car.body.linvel() }] : [];
  let left = 6;
  for (const c of [...mine, ...units, ...ofPlayers, ...street.loose.map((l) => ({ ...l, speed: l.body.linvel() }))]) {
    const z = c.damage.zones;
    const rear = JOINTS[c.model].engine === 'rear';
    const harm = rear ? (z[2] + z[3]) / 2 : (z[0] + z[1]) / 2;
    if (harm < 0.5 || Math.hypot(c.now.x - eye.x, c.now.z - eye.z) > 110 || Math.random() > harm) continue;
    const hub = CARS[c.model].hubs[rear ? 2 : 0][2];
    const at = plus(c.now, rotate(c.turnNow, { x: 0, y: CARS[c.model].max[1] * 0.62, z: hub }));
    blast.steam(at, c.speed, harm, c.now.y);
    const { x, y, z: along } = c.speed;
    log?.happened('steam', at, { x, y, z: along }, harm, c.now.y);
    if (--left === 0) break;
  }
}
/** Every car with its engine running within earshot, but the own. */
function* passing(): Generator<Passing> {
  for (const c of traffic.cars) yield { id: c, x: c.x, y: c.y, z: c.z, model: c.model, speed: c.v, truck: c.rig !== null };
  for (const { car } of police.units) yield { id: car, ...car.now, model: car.model, speed: car.speed, truck: false, siren: police.wanted };
  for (const p of players.all.values()) {
    const { last } = p;
    if (last?.mode === 'drive' && last.car) yield { id: p, x: last.car.p[0], y: last.car.p[1], z: last.car.p[2], model: last.car.model, speed: Math.hypot(...last.car.v), truck: last.car.model === TANKER };
  }
}
/** Follows behind the car. The mouse looks around; left alone, the view swings back. */
function chase(dt: number, now: number): { x: number; y: number; z: number } {
  const car = physics.car!;
  if (now - fly.looked > 1_500 && car.speed > 2) {
    // In a drift it looks between where the car points and where it goes.
    const behind = car.heading + car.drifting * 0.5 + Math.PI;
    const off = Math.atan2(Math.sin(behind - fly.yaw), Math.cos(behind - fly.yaw));
    const ease = 1 - Math.exp(-dt * 5);
    fly.yaw += off * ease;
    fly.pitch += (-0.15 - fly.pitch) * ease;
  }
  const p = car.at(physics.blend);
  // A truck is seen from further back and higher up.
  const big = car.trailer !== null;
  const from = { x: p.x, y: p.y + (big ? 4.4 : car.model < CHOICES ? 1.1 : 1.8), z: p.z };
  const d = fly.direction();
  const back = { x: -d.x, y: -d.y + 0.08, z: -d.z };
  const far = Math.max(0.5, physics.reach(from, back, big ? 21 : 6.8) - 0.3);
  return { x: from.x + back.x * far, y: from.y + back.y * far, z: from.z + back.z * far };
}
function visit(place: Place): void {
  fly.teleport(place.x, place.z, place.y ?? surfaceAt(place.x, place.z) + place.above);
  fly.yaw = place.yaw;
  fly.pitch = place.pitch;
  arrive();
}
visit(places[0]);
const hud = new Hud((x, z) => {
  fly.teleport(x, z);
  arrive();
}, places, visit);

// ---- Playing together
const link = new Link({
  welcome(m) {
    players.reset(m.people, performance.now());
    people.called(m.id, m.name);
    for (const key of m.gone) street.lose(key, false);
  },
  came: (id, name) => players.add(id, name),
  left: (id) => players.all.delete(id),
  at: (id, m) => players.all.get(id)?.hear(m, performance.now()),
  gone: (m) => street.lose(m.key, m.hit),
  boom: (m) => tankers.burst(m.front, m.rig),
  bump: (id, m) => playerCars.bumped(id, m.v),
  status: (s) => people.status(s),
});
street.onGone.push((key, hit) => link.send({ t: 'gone', key, hit }));
playerCars.onBump.push((to, v) => link.send({ t: 'bump', to, v }));
tankers.onExplode.push((front, rig) => link.send({ t: 'boom', front, rig }));

/** Where everybody else's cars stand. */
const taken = () => [...players.all.values()].flatMap(({ last }) => (last ? [last.car?.p ?? last.p] : []).map(([x, , z]) => ({ x, z })));
/** Goes to another player: by car to the road beside them, or through the air if that is where they are. */
function goTo(player: Player): void {
  const { last } = player;
  if (!last) return;
  const [x, y, z] = last.p;
  const spot = last.mode === 'fly' && y - surfaceAt(x, z) > 60 ? null : spotNear({ x, y, z }, taken());
  if (spot) {
    street.clear(spot);
    physics.getIn(spot);
    fly.yaw = physics.car!.heading + Math.PI;
    fly.pitch = -0.15;
  } else {
    if (physics.car) physics.car.driven = false;
    physics.stop();
    fly.teleport(x + 12, z + 12, y + 2);
    fly.yaw = Math.PI / 4;
    fly.pitch = -0.1;
  }
}
let reported = -Infinity;
/** Tells the others where this player is. */
function report(now: number, brake: boolean): void {
  if (!link.open || now - reported < REPORT_EVERY - 4) return;
  reported = now;
  const { car } = physics;
  const round = (v: number, n = 1e3) => Math.round(v * n) / n;
  let at: AtMessage['car'] = null;
  if (car) {
    const [p, q, v] = [car.now, car.turnNow, car.body.linvel()];
    at = {
      model: car.model, paint: car.paint, p: [round(p.x), round(p.y), round(p.z)], q: [round(q.x, 1e5), round(q.y, 1e5), round(q.z, 1e5), round(q.w, 1e5)],
      v: car.body.isEnabled() ? [round(v.x, 100), round(v.y, 100), round(v.z, 100)] : [0, 0, 0], brake, reverse: car.reversing, steer: round(car.wheels[0].steer), harm: [...[...car.damage.zones].map((h) => Math.round(h * 100)), car.damage.lost],
    };
  }
  const { x, y, z } = car?.driven ? car.now : fly.world;
  link.send({ t: 'at', at: round(now, 10), mode: car?.driven ? 'drive' : physics.walking && !physics.waiting ? 'walk' : 'fly', p: [round(x), round(y), round(z)], yaw: round(fly.yaw), car: at });
}
/** Puts the player on the street where the game starts, with a car as new. */
function begin(): void {
  const home = places.find((p) => p.name === 'Detailed block')!;
  const spot = spotNear({ x: home.x, y: surfaceAt(home.x, home.z), z: home.z }, taken()) ?? roadSpot(home.x, surfaceAt(home.x, home.z), home.z);
  street.clear(spot);
  physics.getIn(spot, { model: chosen, paint: Math.floor(Math.random() * colours(chosen)) });
  fly.yaw = physics.car!.heading + Math.PI;
  fly.pitch = -0.15;
}
/** The model chosen on the first screen. */
let chosen = 0;
/** After an arrest: the player can do nothing until the game starts again. */
let busted = false;
police.onBusted.push(() => {
  busted = true;
  alerts.shout('BUSTED', 'The game starts again in a moment');
  setTimeout(function again() {
    // Not in the middle of a film being made.
    if (making) {
      setTimeout(again, 500);
      return;
    }
    police.reset();
    if (physics.car && !physics.car.driven) physics.stop();
    begin();
    busted = false;
    alerts.shout('');
  }, 4_500);
});
police.onEscaped.push(() => alerts.say('You got away from the police.', 4));
tankers.onOwn.push((at) => {
  // The driver is thrown clear on the left.
  physics.dropCar();
  const [x, z] = [at.x + at.tz * 9 + at.tx * 4, at.z - at.tx * 9 + at.tz * 4];
  Object.assign(fly.world, { x, y: at.y + 2, z });
  physics.land(x, at.y + 2, z);
  police.report();
});
tankers.onExplode.push((front) => { if (Math.hypot(front.x - fly.world.x, front.z - fly.world.z) < 70) police.report(); });

/** From the first screen into a car: the first player to a fixed street, the others near somebody already there. */
async function start(): Promise<void> {
  let problem = '';
  for (;;) {
    const { name, model } = await joining.choice(problem);
    const answer = await link.join(name);
    if (answer === 'full') {
      problem = 'The game is full. Try again when somebody has left.';
      continue;
    }
    if (answer === 'none') {
      people.called(0, name);
      people.status('alone');
    }
    const home = places.find((p) => p.name === 'Detailed block')!;
    const all = [...players.all.values()].flatMap(({ last }) => last ?? []);
    const host = all.find((a) => a.mode === 'drive') ?? all.find((a) => a.mode === 'walk') ?? all[0];
    const spot = (host && spotNear({ x: host.p[0], y: host.p[1], z: host.p[2] }, taken())) ?? spotNear({ x: home.x, y: surfaceAt(home.x, home.z), z: home.z }, taken()) ?? roadSpot(home.x, surfaceAt(home.x, home.z), home.z);
    street.clear(spot);
    chosen = model;
    physics.getIn(spot, { model, paint: Math.floor(Math.random() * colours(model)) });
    fly.yaw = physics.car!.heading + Math.PI;
    fly.pitch = -0.15;
    joining.close();
    filmBar.open();
    sounds.start();
    return;
  }
}
void start();

/** All keys in a window one can see through. */
function toggleKeys(): void {
  const keys = document.getElementById('keys')!;
  keys.hidden = !keys.hidden;
}
document.getElementById('keys-open')!.addEventListener('click', (e) => {
  (e.currentTarget as HTMLElement).blur();
  toggleKeys();
});
window.addEventListener('keydown', (e) => {
  if (making || e.repeat || e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement || e.ctrlKey || e.metaKey || e.altKey) return;
  const driving = physics.car?.driven;
  if (e.code === 'KeyH') toggleKeys();
  if (e.code === 'KeyN' && !busted) atlas.toggle();
  if (busted) return;
  if (e.code === 'KeyE') driving ? leaveCar() : takeCar(false);
  if (e.code === 'KeyM') toggleSound();
  if (e.code === 'KeyV' && driving) nextCar();
  if (e.code === 'KeyR' && driving) {
    const { x, y, z } = physics.car!.now;
    toLane(x, y, z);
    fly.yaw = physics.car!.heading + Math.PI;
  } else if (e.code === 'KeyR') takeCar(true);
  if (e.code === 'KeyF') {
    if (driving) physics.car!.driven = false;
    else physics.walking ? physics.stop() : walk();
  }
  if (e.code === 'KeyB') {
    const { x, y, z } = fly.world;
    const d = fly.direction();
    physics.throwCrate({ x: x + d.x * 1.8, y: y + d.y * 1.8, z: z + d.z * 1.8 }, { x: d.x * 14, y: d.y * 14 + 2, z: d.z * 14 });
  }
});

// Smoke from tyres that slide or spin.
let smokeDue = 0;
/** How often the doors of each car have fallen shut so far. */
const slammed = new WeakMap<object, number>();
physics.ticked.push(() => {
  const { car } = physics;
  for (const c of [car, ...street.loose]) {
    if (!c) continue;
    const { slams } = c.damage;
    if (slams > (slammed.get(c.damage) ?? 0)) {
      const at = { x: c.now.x, y: c.now.y, z: c.now.z };
      sounds.clatter(at, 5);
      log?.happened('clatter', at, 5);
    }
    slammed.set(c.damage, slams);
  }
  if (car) marks.track(car, { model: car.model, ride: car.ride, p: car.now, q: car.turnNow, scrub: car.scrub, grounded: car.grounded && car.driven });
  for (const { car: c } of police.units) marks.track(c, { model: c.model, ride: c.ride, p: c.now, q: c.turnNow, scrub: c.scrub, grounded: c.grounded });
  if (!car?.driven || ++smokeDue % 3) return;
  const { x, y, z } = car.body.linvel();
  CARS[car.model].hubs.forEach((hub, i) => {
    // The front tyres only roll along.
    const much = car.scrub[i] * (i < 2 ? 0.55 : 1);
    if (much < 0.28) return;
    const at = plus(car.now, rotate(car.turnNow, { x: hub[0], y: -car.ride, z: hub[2] }));
    blast.tyre(at, { x, y, z }, much, at.y);
    log?.happened('tyre', at, { x, y, z }, much, at.y);
  });
});

/** Whether the game waits while a film is made of the last drive. */
let making = false;
let cancelled = false;
function resize(): void {
  const [wide, high] = [window.innerWidth, window.innerHeight];
  const { wide: w, high: h } = making ? FILM : { wide, high };
  renderer.setPixelRatio(making ? 1 : Math.min(window.devicePixelRatio, 2));
  renderer.setSize(w, h, false);
  picture.setSize();
  camera.aspect = w / h;
  const fit = Math.min(wide / w, high / h);
  const [left, top] = [(wide - w * fit) / 2, (high - h * fit) / 2].map((v) => `${v}px`);
  Object.assign(canvas.style, { left, top, width: `${w * fit}px`, height: `${h * fit}px` });
  document.body.classList.toggle('filming', making);
}
window.addEventListener('resize', resize);
resize();

// ---- Films
let pedals = { throttle: 0, steer: 0, handbrake: false };
const isBraking = ({ throttle, handbrake }: typeof pedals, speed: number) => handbrake || (throttle * speed < 0 && Math.abs(speed) > 0.7);
const facing = (q: Posed['q']) => {
  const [tx, tz] = forward(q);
  return { tx, tz };
};
const slideOf = (car: NonNullable<typeof physics.car>) => {
  const [v, [fx, fz]] = [car.body.linvel(), forward(car.turnNow)];
  return v.x * fz - v.z * fx;
};
physics.ticked.push(() => {
  if (!log) return;
  const { car } = physics;
  log.step({
    own: car && {
      model: car.model, paint: car.paint, ride: car.ride, p: car.now, q: car.turnNow, wheels: car.wheels.map((w) => ({ ...w })), damage: log.damage(car.damage), driven: car.driven,
      braking: car.driven && isBraking(pedals, car.speed), reversing: car.reversing, speed: car.speed, throttle: pedals.throttle, handbrake: pedals.handbrake, slide: slideOf(car), grounded: car.grounded,
      scrub: [...car.scrub], siren: police.wanted && isPolice(car), tank: car.trailer && { p: car.trailer.now, q: car.trailer.turnNow },
    },
    loose: [
      ...street.loose.map((l) => ({ of: l, model: l.model, paint: l.paint, p: l.now, q: l.turnNow, damage: log!.damage(l.damage) })),
      ...police.units.map((u) => ({
        of: u, model: u.car.model, paint: u.car.paint, p: plus(u.car.now, rotate(u.car.turnNow, { x: 0, y: -u.car.ride, z: 0 })), q: u.car.turnNow, damage: log!.damage(u.car.damage), live: liveOf(u),
      })),
    ],
    parts: debris.parts.map(({ mesh, middle, now, turnNow }) => ({ mesh, middle, p: now, q: turnNow })),
    wrecks: tankers.wrecks.map((w) => ({ of: w, half: w.half, p: w.now, q: w.turnNow })),
    crates: physics.crates.map((c) => ({ of: c, p: c.now, q: { ...c.body.rotation() } })),
    gone: street.goneCount,
  }, cinema, [...traffic.cars, ...tankers.standing]);
});
/** Notes down what changes with every picture. */
function recordFrame(now: number): void {
  const { x, y, z } = fly.world;
  const half = ({ x, y, z, tx, tz, slope }: Omit<StreetCar, 'of' | 'rig'> | NonNullable<StreetCar['rig']>) => ({ x, y, z, tx, tz, slope });
  log!.frame({
    cars: [...traffic.cars, ...tankers.standing].map((c) => ({ of: c, ...half(c), model: c.model, paint: c.paint, v: c.v, braking: c.braking, spin: c.spin, steer: c.steer, rig: c.rig && { ...half(c.rig), paint: c.rig.paint } })),
    people: [...players.all.values()].flatMap((p) => {
      const s = p.shown(now);
      return s ? [{ of: p, s, damage: log!.damage(p.damage) }] : [];
    }),
    signals: traffic.time, eye: { x, y, z, yaw: fly.yaw, pitch: fly.pitch, fov: FOV },
  }, physics.blend);
  if (log!.length >= LONGEST) void filmBar.toggle();
}

/** Loads and shows the land for a viewer. */
function showLand(dt: number, eye: Point, way: Point, time: number): void {
  signals.update(eye, origin, time);
  const height = eye.y - surfaceAt(eye.x, eye.z);
  tiles.update(eye.x, Math.max(0, height), eye.z);
  details.update(camera, tiles.blocks, tiles.version);
  grass.update(dt, camera, tiles.blocks, tiles.version, height);
  sun.update(eye, way, Math.max(0, height), tiles.version);
}
function placeCamera({ x, y, z, yaw, pitch, fov }: Shot): void {
  origin.follow(x, z);
  camera.position.set(x - origin.x, y, z - origin.z);
  camera.rotation.set(pitch, yaw, 0);
  camera.fov = fov;
  camera.near = NEAR;
  camera.far = MIDDLE;
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld();
}
/** Draws one moment of a recorded drive. */
function drawMoment(m: Moment, dt: number): void {
  const { eye } = m;
  placeCamera(eye);
  street.goneUntil = m.gone;
  drawCars(eye, m.cars, m.loose);
  people.draw(dt, origin, m.people as Parameters<typeof people.draw>[2]);
  const still = <T extends { p: Point; q: { x: number; y: number; z: number; w: number } }>(v: T) => ({ ...v, before: v.p, now: v.p, turnBefore: v.q, turnNow: v.q });
  debris.show(m.parts.map((p) => p.mesh));
  debris.update(origin, 0, m.parts.map(still));
  crates.update({ crates: m.crates.map((c) => ({ ...still(c), body: { rotation: () => c.q } })), blend: 0 }, origin);
  const { own } = m;
  const trucks: Truck[] = [...m.cars, ...othersTrucks(m.people as Parameters<typeof othersTrucks>[0])];
  if (own?.tank) trucks.push(truckOf(own.paint, own.ride, own, own.tank, { braking: own.braking, spin: own.wheels[0].spin, steer: own.wheels[0].steer }));
  crowd.beacons.time.value = m.at * STEP;
  skids.update(origin);
  tankerView.update(camera, origin, trucks, { wrecks: m.wrecks.map(still) }, 0);
  effects.update(dt, camera, origin);
  carView.update({ car: m.own && { ...still(m.own), at: () => m.own!.p }, blend: 0 }, origin, own?.braking ?? false, own?.siren ?? false);
  crowd.end();
  const flat = Math.cos(eye.pitch);
  showLand(dt, eye, { x: -Math.sin(eye.yaw) * flat, y: Math.sin(eye.pitch), z: -Math.cos(eye.yaw) * flat }, m.signals);
}

interface Cue { ear: Ear; driven: Driven | null; passing: Passing[]; pace: number; dt: number; heard: ((s: CarSounds) => void)[] }
/** Plays the recorded drive again and films it, picture by picture. The game stands still meanwhile. */
async function makeFilm(drive: DriveLog, progress: (part: number) => void): Promise<{ name: string; size: number } | null> {
  drive.finish();
  const pictures = Math.max(1, Math.floor(drive.filmLength * FILM.rate));
  const cues: Cue[] = [];
  const mine = new Blast(daylight.sun, softSpot());
  const lines = new SkidMarks();
  let marked = 0;
  let encoder: Film | null = null;
  making = true;
  cancelled = false;
  hush(true);
  document.getElementById('tags')!.hidden = true;
  const smoking = blast.group.visible;
  blast.group.visible = false;
  scene.add(mine.group, lines.mesh);
  marks.mesh.visible = false;
  effects = mine;
  skids = lines;
  resize();
  try {
    await Promise.all([...new Set(drive.steps.flatMap((s) => (s.own ? [s.own.model] : [])))].map((m) => carView.want(m)));
    encoder = new Film(canvas);
    let [step, next, cut] = [0, 0, -1];
    for (let i = 0; i < pictures; i++) {
      const to = drive.stepAt(i / FILM.rate);
      const dt = (to - step) * STEP;
      step = to;
      const m = drive.moment(step);
      const { eye } = m;
      for (; marked <= step && marked < drive.steps.length; marked++) {
        const { own } = drive.steps[marked];
        if (own) lines.track(drive, { ...own, grounded: own.grounded && own.driven });
      }
      const heard: Cue['heard'] = [];
      mine.onBang = (far) => heard.push(() => mine.bang(far));
      for (; next < drive.happenings.length && drive.happenings[next].at <= step; next++) {
        const { run, args } = drive.happenings[next];
        const [at, a, b, c, d, e] = args as [Point, never, never, never, never, never];
        if (run === 'tyre') mine.tyre(at, a, b, c);
        if (run === 'steam') mine.steam(at, a, b, c);
        if (run === 'tanker') mine.start(at, a, b, eye);
        if (run === 'clatter') heard.push((s) => s.clatter(at, a));
        if (run === 'scrape') {
          mine.scrape(at, a, b);
          heard.push((s) => s.rub(at, c));
        }
        if (run === 'crash') {
          mine.crash(at, a, b, c, d, e);
          heard.push((s) => s.crash(at, c));
        }
      }
      drawMoment(m, dt);
      // Everything around has to be there before the picture is taken; most of all at the start, which may be far away.
      const patience = performance.now() + (i === 0 ? 25_000 : m.cut !== cut ? 4_000 : 1_500);
      while (tiles.pending > 0 && performance.now() < patience && !cancelled) {
        await new Promise((r) => setTimeout(r, 15));
        drawMoment(m, 0);
      }
      cut = m.cut;
      if (cancelled) return null;
      mine.rattle(camera);
      draw();
      await encoder.add();
      const e = camera.matrixWorld.elements;
      const { own } = m;
      cues.push({
        ear: { x: eye.x, y: eye.y, z: eye.z, rx: e[0], rz: e[2] }, pace: m.pace, dt, heard, driven: own?.driven ? own : null,
        passing: [
          ...m.cars.map((c) => ({ id: c.of, x: c.x, y: c.y, z: c.z, model: c.model, speed: c.v, truck: c.rig !== null })),
          ...m.loose.flatMap((l) => (l.live ? [{ id: l.of, ...l.p, model: l.model, speed: 12, truck: false, siren: l.live.siren }] : [])),
          ...m.people.flatMap(({ of, s }) => (s.mode === 'drive' && s.car ? [{ id: of, ...s.car.p, model: s.car.model, speed: Math.hypot(s.car.v.x, s.car.v.y, s.car.v.z), truck: false }] : [])),
        ].filter((p) => Math.hypot(p.x - eye.x, p.z - eye.z) < ('siren' in p && p.siren ? 420 : 100)),
      });
      progress((i / pictures) * 0.97);
      // The others should not think this player has gone.
      if (physics.car?.driven) report(performance.now(), false);
      await breathe();
    }
    const cars = new CarSounds(sounds.buffers);
    let use: ReturnType<typeof filmSpeakers> | null = null;
    const film = await encoder.finish((audio, i) => {
      use ??= filmSpeakers(audio);
      const { ear, driven, passing, pace, dt, heard } = cues[i];
      use(() => {
        cars.start();
        cars.update(dt, ear, driven, passing, pace);
        dull(pace);
        for (const run of heard) run(cars);
      });
    });
    if (cancelled) return null;
    return { name: save(film), size: film.size };
  } finally {
    encoder?.close();
    making = false;
    effects = blast;
    skids = marks;
    blast.group.visible = smoking;
    scene.remove(mine.group, lines.mesh);
    mine.dispose();
    lines.dispose();
    street.goneUntil = Infinity;
    debris.show(null);
    camera.fov = FOV;
    document.getElementById('tags')!.hidden = false;
    resize();
    hush(false);
    last = performance.now();
  }
}
const filmBar = new FilmBar({
  recorded: () => log?.length ?? null,
  start() {
    cinema.stop();
    cinema.on = true;
    log = new DriveLog();
  },
  async make(progress) {
    const drive = log!;
    log = null;
    cinema.on = false;
    if (drive.steps.length < 30 || !drive.frames.length) throw new Error('The recording is too short.');
    return makeFilm(drive, progress);
  },
  cancel: () => { cancelled = true; },
});

function pass(near: number, far: number, what = scene): void {
  camera.near = near;
  camera.far = far;
  camera.updateProjectionMatrix();
  renderer.render(what, camera);
}

function draw(): void {
  sky.position.copy(camera.position);
  ocean.position.set(camera.position.x, SEA_LEVEL, camera.position.z);
  renderer.info.reset();
  renderer.setRenderTarget(picture.target);
  renderer.clear();
  const gl = renderer.getContext() as WebGL2RenderingContext;
  sky.visible = false;
  crowd.group.visible = signals.mesh.visible = details.group.visible = tankerView.group.visible = people.group.visible = true;
  const smoking = effects.group.visible;
  const growing = grass.group.visible;
  const skidding = skids.mesh.visible;
  carView.group.visible = physics.car !== null;
  // Shadows get drawn along with this first part, so everything has to be there.
  gl.depthRange(0, NEAR_DEPTHS);
  // three.js merges the samples of smoothed edges after every pass. Once, after the last, is enough.
  gl.blitFramebuffer = () => {};
  pass(NEAR, MIDDLE);
  Reflect.deleteProperty(gl, 'blitFramebuffer');
  sky.visible = true;
  crowd.group.visible = carView.group.visible = signals.mesh.visible = details.group.visible = tankerView.group.visible = effects.group.visible = grass.group.visible = people.group.visible = skids.mesh.visible = false;
  gl.depthRange(NEAR_DEPTHS, 1);
  if (smoking) gl.blitFramebuffer = () => {};
  pass(MIDDLE, FAR);
  if (smoking) {
    Reflect.deleteProperty(gl, 'blitFramebuffer');
    gl.depthRange(0, NEAR_DEPTHS);
    pass(NEAR, MIDDLE, effects.clouds);
  }
  gl.depthRange(0, 1);
  effects.group.visible = smoking;
  skids.mesh.visible = skidding;
  skids.drawn();
  grass.group.visible = growing;
  camera.updateMatrixWorld();
  const { x, y, z, power } = effects.light;
  const seen = new THREE.Vector3(x - origin.x, y, z - origin.z).applyMatrix4(camera.matrixWorldInverse);
  picture.fire.set(seen.x, seen.y, seen.z, power);
  picture.show(camera, NEAR, MIDDLE);
  // Until the next picture, the camera sees what is near: cars out of its view are left out.
  camera.near = NEAR;
  camera.far = MIDDLE;
  camera.updateProjectionMatrix();
}

/** The player as the police last knew them. */
let quarry: Parameters<typeof police.update>[1] = null;
let last = performance.now();
renderer.setAnimationLoop(() => {
  if (making) return;
  const now = performance.now();
  const frameMs = now - last;
  last = now;

  const dt = Math.min(frameMs / 1000, 0.1);
  // Under arrest the car just stands.
  const drive = (pedals = busted ? { throttle: 0, steer: 0, handbrake: true } : fly.drive());
  let car = physics.car;
  const view = fly.direction();
  const flat = Math.hypot(view.x, view.z) || 1;
  const me = car?.driven ? car.now : fly.world;
  // No longer a step than physics takes, so that both slow down together on a slow computer.
  traffic.update(Math.min(dt, 4 / 60), { x: me.x, y: Math.max(0, me.y - surfaceAt(me.x, me.z)), z: me.z, dx: view.x / flat, dz: view.z / flat }, [...street.obstacles(), ...tankers.obstacles(), ...playerCars.obstacles(now)]);
  playerCars.begin(now);
  if (!joining.open) {
    const v = car?.driven ? car.body.linvel() : { x: 0, z: 0 };
    const eyes = physics.eyes();
    const p = car?.driven ? { ...car.now, y: car.now.y - car.ride } : eyes && { ...eyes, y: eyes.y - 1.65 };
    // Up in the air there is nobody to arrest; while landing after a jump they wait.
    police.update(Math.min(dt, 4 / 60), p ? { ...p, vx: v.x, vz: v.z, onFoot: !car?.driven, dx: view.x / flat, dz: view.z / flat } : physics.waiting && quarry ? quarry : null);
    quarry = p && { ...p, vx: v.x, vz: v.z, onFoot: !car?.driven, dx: view.x / flat, dz: view.z / flat };
  }
  physics.update(dt, car?.driven ? car.now : fly.world, tiles.block, busted ? { x: 0, z: 0, run: false, jump: false } : fly.wish(), drive);
  // It may have blown up meanwhile.
  car = physics.car;
  physics.tidy(fly.world);
  playerCars.harm(now, dt);
  debris.update(origin, physics.blend);
  steam(dt);
  // While the ground below loads, the camera waits where it is.
  fly.update(dt, car?.driven ? chase(dt, now) : physics.walking ? (physics.eyes() ?? fly.world) : null);
  crates.update(physics, origin);
  drawCars(fly.world, traffic.cars, looseNow());
  people.update(dt, now, origin);
  const braking = car !== null && car.driven && isBraking(drive, car.speed);
  const trucks: Truck[] = [...traffic.cars, ...tankers.standing, ...othersTrucks([...players.all.values()].map((of) => ({ of, s: of.shown(now) })))];
  if (car?.trailer) trucks.push(truckOf(car.paint, car.ride, between(car), between(car.trailer), { braking, spin: car.wheels[0].spin, steer: car.wheels[0].steer }));
  tankerView.update(camera, origin, trucks, tankers, physics.blend);
  camera.updateMatrixWorld();
  blast.update(dt, camera, origin, car?.driven ? between(car).p : null);
  marks.update(origin);
  crowd.beacons.time.value = (now / 1000) % 1_000;
  carView.update(physics, origin, braking, car !== null && police.wanted && isPolice(car));
  grass.press([car && { ...car.now, ...facing(car.turnNow) }, ...street.loose.map((l) => ({ ...l.now, ...facing(l.turnNow) })), ...police.units.map((u) => ({ ...u.car.now, ...facing(u.car.turnNow) }))]
    .filter((c) => c !== null).sort((a, b) => Math.hypot(a.x - fly.world.x, a.z - fly.world.z) - Math.hypot(b.x - fly.world.x, b.z - fly.world.z)));
  report(now, braking);
  crowd.end();
  showLand(dt, fly.world, fly.direction(), traffic.time);
  let driven = null;
  if (car?.driven) {
    driven = { model: car.model, speed: car.speed, throttle: drive.throttle, handbrake: drive.handbrake, slide: slideOf(car), grounded: car.grounded };
  }
  camera.updateMatrixWorld();
  sounds.update(dt, { ...fly.world, rx: camera.matrixWorld.elements[0], rz: camera.matrixWorld.elements[2] }, driven, [...passing()]);
  if (log) recordFrame(now);
  blast.rattle(camera);
  draw();
  if (!making) filmBar.update();
  alerts.update(now, police.wanted, police.unseen, police.arrest);
  const spot = car?.driven ? car.now : fly.world;
  atlas.update(now, dt, {
    x: spot.x, z: spot.z, yaw: fly.yaw, heading: car?.driven ? car.heading : fly.yaw + Math.PI, speed: car?.driven ? car.speed : 0,
    others: [
      ...[...players.all.values()].flatMap(({ last: l }) => (l ? [{ x: l.p[0], z: l.p[2], police: false }] : [])),
      ...(police.wanted ? police.units.map((u) => ({ x: u.car.now.x, z: u.car.now.z, police: true })) : []),
    ],
  });
  people.label(now, camera, origin, physics, fly.world);
  hud.update(now, frameMs, fly, origin, tiles, renderer, physics, car?.driven ? roadUnder(roads, car.now.x, car.now.y, car.now.z) : null);
});

// Handles for the browser console and automated checks; not in production builds.
if (import.meta.env.DEV) Object.assign(window, { game: { police, atlas, alerts, marks, takeCar, leaveCar, cinema, filmBar, recording: () => log, makeFilm, drawMoment, debris, sounds, players, playerCars, people, link, grass, tankers, tankerView, blast, details, sun, picture, daylight, crowd, street, traffic, carView, roadSpot, physics, fly, origin, tiles, renderer, scene, camera, draw, places, visit, linesNear, along } });
