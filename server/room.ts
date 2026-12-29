import { type AtMessage, EARSHOT, PLAYERS_MOST, readMessage, type ToPlayer } from '../src/net/protocol.ts';

/** The way back to one browser. */
export interface Line {
  send(text: string): void;
  close(): void;
  /** Bytes still waiting to go out. */
  waiting(): number;
}
interface Allowance { left: number; most: number; perSecond: number }

/** Someone connected; a player once they have given a name. */
export class Visitor {
  id = -1;
  name = '';
  key = '';
  at: AtMessage | null = null;
  /** When each other player last heard where this one is. */
  readonly told = new Map<number, number>();
  readonly line: Line;
  seen: number;
  readonly talk: Allowance = { left: 150, most: 150, perSecond: 60 };
  readonly booms: Allowance = { left: 12, most: 12, perSecond: 1 };
  readonly bumps: Allowance = { left: 6, most: 6, perSecond: 3 };

  constructor(line: Line, now: number) {
    this.line = line;
    this.seen = now;
  }
}

const GONE_MOST = 5_000;
/** A connection this far behind only gets what matters. */
const BEHIND = 64_000;
const FAR_EVERY = 1_000;
/** A tanker can only blow up near whoever reports it. */
const BOOM_REACH = 800;
/** Two cars that bump are next to each other, give or take the time a message takes. */
const BUMP_REACH = 60;

/** Everyone playing together. Knows nothing about sockets, so it can be tested without them. */
export class Room {
  readonly players = new Map<number, Visitor>();
  /** Parked cars that are no longer where they stood, oldest first. */
  readonly gone = new Set<string>();

  enter(line: Line, now: number): Visitor {
    return new Visitor(line, now);
  }

  hear(from: Visitor, text: string, now: number): void {
    const passed = Math.max(0, now - from.seen) / 1000;
    from.seen = now;
    for (const a of [from.talk, from.booms, from.bumps]) a.left = Math.min(a.most, a.left + passed * a.perSecond);
    if (from.talk.left < 1) return;
    from.talk.left--;
    const m = readMessage(text);
    if (!m) return;
    if (m.t === 'join') {
      if (from.id < 0) this.join(from, m.name, m.key);
      return;
    }
    if (from.id < 0) return;
    const { id } = from;
    if (m.t === 'at') {
      from.at = m;
      const said = JSON.stringify({ ...m, id } satisfies ToPlayer);
      for (const to of this.players.values()) {
        if (to === from || to.line.waiting() > BEHIND) continue;
        if (!this.near(from, to) && now - (from.told.get(to.id) ?? -Infinity) < FAR_EVERY) continue;
        from.told.set(to.id, now);
        to.line.send(said);
      }
    } else if (m.t === 'gone') {
      if (this.gone.has(m.key)) return;
      this.gone.add(m.key);
      if (this.gone.size > GONE_MOST) this.gone.delete(this.gone.values().next().value!);
      this.tell({ ...m, id }, from);
    } else if (m.t === 'bump') {
      const to = this.players.get(m.to);
      const [a, b] = [from.at?.p, to?.at?.car?.p];
      if (!to || to === from || !a || !b || from.bumps.left < 1 || Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) > BUMP_REACH) return;
      from.bumps.left--;
      to.line.send(JSON.stringify({ ...m, id } satisfies ToPlayer));
    } else {
      const p = from.at?.p;
      if (!p || from.booms.left < 1 || Math.hypot(m.rig.x - p[0], m.rig.z - p[2]) > BOOM_REACH || Math.hypot(m.rig.x - m.front.x, m.rig.z - m.front.z) > 20) return;
      from.booms.left--;
      for (const to of this.players.values()) if (to !== from && this.near(from, to)) to.line.send(JSON.stringify({ ...m, id } satisfies ToPlayer));
    }
  }

  private near(a: Visitor, b: Visitor): boolean {
    return !a.at || !b.at || Math.hypot(a.at.p[0] - b.at.p[0], a.at.p[2] - b.at.p[2]) < EARSHOT;
  }

  private join(who: Visitor, name: string, key: string): void {
    // The same browser coming back takes its old place.
    for (const old of [...this.players.values()]) {
      if (old.key !== key) continue;
      this.leave(old);
      old.line.close();
    }
    if (this.players.size >= PLAYERS_MOST) {
      who.line.send(JSON.stringify({ t: 'full' } satisfies ToPlayer));
      return;
    }
    let id = 0;
    while (this.players.has(id)) id++;
    who.id = id;
    who.key = key;
    who.name = this.unused(name);
    const people = [...this.players.values()].map((p) => ({ id: p.id, name: p.name, at: p.at }));
    who.line.send(JSON.stringify({ t: 'welcome', id, name: who.name, people, gone: [...this.gone] } satisfies ToPlayer));
    this.players.set(id, who);
    this.tell({ t: 'came', id, name: who.name }, who);
  }

  /** "Sam", then "Sam 2", "Sam 3" and so on. */
  private unused(name: string): string {
    const taken = new Set([...this.players.values()].map((p) => p.name.toLowerCase()));
    let out = name;
    for (let n = 2; taken.has(out.toLowerCase()); n++) out = `${name} ${n}`;
    return out;
  }

  private tell(m: ToPlayer, except: Visitor): void {
    const text = JSON.stringify(m);
    for (const p of this.players.values()) if (p !== except) p.line.send(text);
  }

  leave(who: Visitor): void {
    if (who.id < 0 || this.players.get(who.id) !== who) return;
    this.players.delete(who.id);
    for (const p of this.players.values()) p.told.delete(who.id);
    this.tell({ t: 'left', id: who.id }, who);
    who.id = -1;
    // With everybody gone the streets are tidied up.
    if (!this.players.size) this.gone.clear();
  }
}
