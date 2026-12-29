import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { WebSocket } from 'ws';
import { type AtMessage, cleanName, readMessage, type ToPlayer } from '../src/net/protocol.ts';
import { Player } from '../src/net/Players.ts';
import { attachPlayers } from '../server/attach.ts';
import { Room, type Visitor } from '../server/room.ts';

const at = (x: number, time = 0, more: Partial<AtMessage> = {}): AtMessage => ({
  t: 'at', at: time, mode: 'drive', p: [x, 5, 0], yaw: 0,
  car: { model: 0, paint: 0, p: [x, 5, 0], q: [0, 0, 0, 1], v: [0, 0, 0], brake: false, reverse: false, steer: 0, harm: [0, 0, 0, 0, 0, 0, 0, 0] }, ...more,
});
const half = (x: number) => ({ x, y: 5, z: 0, tx: 1, tz: 0, slope: 0 });

/** Somebody in a room, with everything they were told. */
function guest(room: Room, name: string, now = 0, key = `key-of-guest-${Math.random().toString(36).slice(2)}`) {
  const got: ToPlayer[] = [];
  let closed = false;
  const visitor: Visitor = room.enter({ send: (t) => got.push(JSON.parse(t)), close: () => { closed = true; }, waiting: () => 0 }, now);
  const say = (m: unknown, time = now) => room.hear(visitor, typeof m === 'string' ? m : JSON.stringify(m), time);
  say({ t: 'join', name, key });
  return { got, visitor, say, key, of: (t: ToPlayer['t']) => got.filter((m) => m.t === t), get closed() { return closed; } };
}

test('names are cleaned and never the same twice', () => {
  assert.equal(cleanName('  Sam \n\t the   Great '), 'Sam the Great');
  assert.equal(cleanName('a\u202Eb\u200Bc\u0000'), 'a b c');
  assert.equal(cleanName('   '), 'Player');
  assert.equal(cleanName(undefined), 'Player');
  assert.equal(cleanName('x'.repeat(500)).length, 20);
  assert.equal(cleanName('ஷத்ராக்'), 'ஷத்ராக்');
  const room = new Room();
  const names = ['Sam', 'sam', 'Sam 2', 'Sam', '<b>Sam</b>'].map((n) => guest(room, n).visitor.name);
  assert.equal(names[0], 'Sam');
  assert.equal(names[1], 'sam 2');
  assert.equal(new Set(names.map((n) => n.toLowerCase())).size, 5);
});

test('messages that are not as expected are refused', () => {
  assert.ok(readMessage(JSON.stringify(at(3))));
  const bad: unknown[] = [
    null, [], 5, 'x', {}, { t: 'at' }, { ...at(1), p: [1, 2] }, { ...at(1), p: [1, 'a', 2] }, { ...at(1), p: [9e9, 0, 0] }, { ...at(1), p: [0, 1e6, 0] }, { ...at(1), mode: 'swim' },
    { ...at(1), car: null }, { ...at(1), car: { ...at(1).car, model: 99 } }, { ...at(1), car: { ...at(1).car, paint: -1 } }, { ...at(1), car: { ...at(1).car, q: [0, 0, 0, 0] } }, { ...at(1), car: { ...at(1).car, v: [1e9, 0, 0] } },
    { ...at(1), car: { ...at(1).car, harm: [0] } }, { ...at(1), car: { ...at(1).car, harm: [0, 0, 0, 0, 0, 0, 101, 0] } }, { ...at(1), car: { ...at(1).car, harm: [0, 0, 0, 0, 0, 0, 0, 4_096] } }, { t: 'gone', key: '../../x', hit: true }, { t: 'gone', key: 5 }, { t: 'boom', front: half(0) }, { t: 'boom', front: half(0), rig: { ...half(0), tx: 0 } }, { t: 'join', name: 'x' }, { t: 'welcome' }, { t: 'bump', to: 1, v: [99, 0] }, { t: 'bump', to: 77, v: [1, 0] },
  ];
  for (const m of bad) assert.equal(readMessage(JSON.stringify(m)), null, JSON.stringify(m));
  assert.equal(readMessage('{"t":'), null);
  assert.equal(readMessage(JSON.stringify(at(1)).replace('"yaw":0', '"yaw":1e999')), null);
  assert.ok(!('extra' in readMessage(JSON.stringify({ ...at(1), extra: 'x'.repeat(50) }))!));
});

test('players hear about each other, near ones at once and far ones once a second', () => {
  const room = new Room();
  const [a, b, c] = ['A', 'B', 'C'].map((n) => guest(room, n));
  assert.deepEqual(a.of('came').map((m) => 'name' in m && m.name), ['B', 'C']);
  a.say(at(0));
  b.say(at(100));
  c.say(at(90_000));
  for (const g of [b, c]) g.got.length = 0;
  for (let t = 1_050; t <= 4_000; t += 50) a.say(at(t / 100, t), t);
  assert.equal(b.of('at').length, 60);
  assert.ok(c.of('at').length >= 3 && c.of('at').length <= 4, `${c.of('at').length} for the far one`);
  const late = guest(room, 'D', 4_000);
  const welcome = late.got[0];
  assert.ok(welcome.t === 'welcome' && welcome.people.length === 3 && welcome.people[0].at!.p[0] === 40);
  const { id } = b.visitor;
  room.leave(b.visitor);
  assert.deepEqual(a.of('left'), [{ t: 'left', id }]);
  assert.equal(guest(room, 'E', 4_000).visitor.id, id, 'a free number is used again');
});

test('taken cars are remembered and explosions passed on to those nearby', () => {
  const room = new Room();
  const [a, b, c] = ['A', 'B', 'C'].map((n) => guest(room, n));
  a.say(at(0));
  b.say(at(100));
  c.say(at(90_000));
  a.say({ t: 'gone', key: '1/-2/6', hit: false });
  b.say({ t: 'gone', key: '1/-2/6', hit: true });
  assert.equal(b.of('gone').length + a.of('gone').length + c.of('gone').length, 2);
  a.say({ t: 'boom', front: half(50), rig: half(45) });
  assert.equal(b.of('boom').length, 1);
  assert.equal(c.of('boom').length + a.of('boom').length, 0);
  a.say({ t: 'boom', front: half(5_000), rig: half(4_995) });
  assert.equal(b.of('boom').length, 1, 'one far from whoever reports it does not count');
  a.say({ t: 'bump', to: b.visitor.id, v: [3, 0] });
  assert.equal(b.of('bump').length, 0, 'they are 100 m apart');
  b.say(at(5));
  a.say({ t: 'bump', to: b.visitor.id, v: [3, 0] });
  a.say({ t: 'bump', to: 12, v: [3, 0] });
  assert.deepEqual([b.of('bump').length, c.of('bump').length], [1, 0]);
  const late = guest(room, 'D');
  assert.ok(late.got[0].t === 'welcome' && late.got[0].gone.join() === '1/-2/6');
  for (const g of [a, b, c, late]) room.leave(g.visitor);
  assert.equal(room.gone.size, 0);
});

test('a full game says so, a flood is cut off and a returning player keeps the name', () => {
  const room = new Room();
  const all = Array.from({ length: 16 }, (_, i) => guest(room, `P${i}`));
  const extra = guest(room, 'One more');
  assert.deepEqual(extra.got, [{ t: 'full' }]);
  extra.say(at(1));
  assert.equal(all[0].of('at').length, 0, 'nobody hears someone who did not get in');
  const back = guest(room, 'P3', 0, all[3].key);
  assert.equal(back.visitor.name, 'P3');
  assert.ok(all[3].closed);
  room.leave(all[3].visitor);
  assert.equal(room.players.size, 16, 'the old connection closing does not throw the new one out');
  for (let i = 0; i < 2_000; i++) back.say(at(i));
  assert.ok(all[0].of('at').length < 151);
});

test('real connections: only from the same page address, and gone when closed', async () => {
  const server = createServer();
  const { room, close } = attachPlayers(server);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  const url = `ws://127.0.0.1:${port}/players`;
  const refused = async (address: string, origin?: string) => {
    const ws = new WebSocket(address, origin ? { origin } : {});
    await once(ws, 'error');
  };
  await refused(url, 'http://evil.example');
  await refused(url);
  await refused(`ws://127.0.0.1:${port}/other`, `http://127.0.0.1:${port}`);
  const open = async (name: string) => {
    const ws = new WebSocket(url, { origin: `http://127.0.0.1:${port}` });
    await once(ws, 'open');
    const got: ToPlayer[] = [];
    ws.on('message', (d) => got.push(JSON.parse(String(d))));
    ws.send(JSON.stringify({ t: 'join', name, key: `key-for-${name}` }));
    while (!got.length) await new Promise((r) => setTimeout(r, 5));
    return { ws, got };
  };
  const until = async (ok: () => boolean) => {
    for (let i = 0; i < 400 && !ok(); i++) await new Promise((r) => setTimeout(r, 5));
    assert.ok(ok());
  };
  const [a, b] = [await open('Anna'), await open('Ben')];
  b.ws.send(JSON.stringify(at(7)));
  await until(() => a.got.some((m) => m.t === 'at' && m.p[0] === 7));
  b.ws.terminate();
  await until(() => a.got.some((m) => m.t === 'left'));
  const before = room.players.size;
  a.ws.send('x'.repeat(10_000));
  await until(() => room.players.size === before - 1);
  close();
  server.close();
});

test('another car moves smoothly although messages come unevenly', () => {
  const player = new Player({ id: 0, name: 'A', at: null }, 0);
  // 30 m/s, reported 20 times a second from a clock 5,000 s ahead, arriving 5 to 55 ms late, one in twenty lost.
  let r = 7;
  const random = () => (r = (r * 16_807) % 2_147_483_647) / 2_147_483_647;
  const post: { when: number; m: AtMessage }[] = [];
  for (let t = 0; t < 10_000; t += 50) {
    if (random() < 0.05) continue;
    const m = at((t / 1000) * 30, t + 5e6);
    m.car!.v = [30, 0, 0];
    post.push({ when: Math.max(t + 5 + random() * 50, post.at(-1)?.when ?? 0), m });
  }
  let last: number | null = null;
  let worst = 0;
  for (let now = 0; now < 9_800; now += 1000 / 60) {
    while (post.length && post[0].when <= now) player.hear(post[0].m, post.shift()!.when);
    const x = player.shown(now)?.car?.p.x;
    if (x === undefined || now < 1_000) continue;
    if (last !== null) worst = Math.max(worst, Math.abs(x - last - 0.5));
    last = x;
    assert.ok(Math.abs(x - (now - 110) * 0.03) < 1.7, `${x} at ${now}`);
  }
  assert.ok(worst < 0.15, `a step ${worst.toFixed(2)} m off`);
  // Silence: it rolls on for a moment, then stands.
  const [p, q] = [player.shown(20_000)!, player.shown(30_000)!];
  assert.equal(p.car!.p.x, q.car!.p.x);
  assert.equal(p.car!.v.x, 0);
});

test('a jump to another place is not driven through everything in between', () => {
  const player = new Player({ id: 0, name: 'A', at: null }, 0);
  player.hear(at(0, 0), 0);
  player.hear(at(5_000, 50), 50);
  for (let now = 100; now < 300; now += 4) assert.ok([0, 5_000].includes(player.shown(now)!.car!.p.x));
});
