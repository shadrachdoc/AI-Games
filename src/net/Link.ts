import { type AtMessage, type BoomMessage, type BumpMessage, type GoneMessage, SOCKET_PATH, type ToPlayer, type ToServer } from './protocol.ts';

type Welcome = Extract<ToPlayer, { t: 'welcome' }>;
export type Status = 'alone' | 'joined' | 'lost';
export interface Listener {
  welcome(m: Welcome): void;
  came(id: number, name: string): void;
  left(id: number): void;
  at(id: number, m: AtMessage): void;
  gone(m: GoneMessage): void;
  boom(m: BoomMessage): void;
  bump(id: number, m: BumpMessage): void;
  status(s: Status): void;
}

/** How long to wait for an answer before playing alone. */
const PATIENCE = 4_000;
const BEHIND = 64_000;

/** The connection to the server. Once made, it is made again by itself whenever it breaks. */
export class Link {
  private readonly url: string;
  private readonly listener: Listener;
  private readonly key = [...crypto.getRandomValues(new Uint8Array(12))].map((b) => b.toString(16).padStart(2, '0')).join('');
  private socket: WebSocket | null = null;
  private name = '';
  private joined = false;
  private wait = 1_000;

  constructor(listener: Listener, url = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}${SOCKET_PATH}`) {
    this.listener = listener;
    this.url = url;
  }

  /** 'none' when there is no server to play on. */
  join(name: string): Promise<'joined' | 'full' | 'none'> {
    this.name = name;
    return new Promise((resolve) => {
      let socket: WebSocket;
      try {
        socket = new WebSocket(this.url);
      } catch {
        resolve('none');
        return;
      }
      let answered = false;
      const answer = (a: 'joined' | 'full' | 'none') => {
        if (answered) return;
        answered = true;
        clearTimeout(timer);
        resolve(a);
        if (a !== 'joined') socket.close();
      };
      const timer = setTimeout(() => answer('none'), PATIENCE);
      socket.addEventListener('open', () => socket.send(JSON.stringify({ t: 'join', name: this.name, key: this.key } satisfies ToServer)));
      socket.addEventListener('message', (e) => {
        const m = JSON.parse(String(e.data)) as ToPlayer;
        if (m.t === 'full') answer('full');
        else if (m.t === 'welcome' && !answered) {
          this.socket = socket;
          this.joined = true;
          this.wait = 1_000;
          this.listener.welcome(m);
          this.listener.status('joined');
          answer('joined');
        } else if (this.socket === socket) this.pass(m);
      });
      socket.addEventListener('close', () => {
        answer('none');
        if (this.socket !== socket) return;
        this.socket = null;
        this.listener.status('lost');
        this.again();
      });
    });
  }

  private pass(m: ToPlayer): void {
    const to = this.listener;
    if (m.t === 'at') to.at(m.id, m);
    else if (m.t === 'came') to.came(m.id, m.name);
    else if (m.t === 'left') to.left(m.id);
    else if (m.t === 'gone') to.gone(m);
    else if (m.t === 'boom') to.boom(m);
    else if (m.t === 'bump') to.bump(m.id, m);
  }

  private again(): void {
    setTimeout(async () => {
      this.wait = Math.min(10_000, this.wait * 1.6);
      if (await this.join(this.name) !== 'joined') this.again();
    }, this.wait);
  }

  get open(): boolean {
    return this.joined && this.socket?.readyState === WebSocket.OPEN;
  }

  send(m: ToServer): void {
    // Where the player is goes out again soon; everything else must arrive.
    if (this.open && (m.t !== 'at' || this.socket!.bufferedAmount < BEHIND)) this.socket!.send(JSON.stringify(m));
  }
}
