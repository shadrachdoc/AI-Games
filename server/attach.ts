import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { type WebSocket, WebSocketServer } from 'ws';
import { SOCKET_PATH } from '../src/net/protocol.ts';
import { Room } from './room.ts';

const CHECK_EVERY = 10_000;
/** Connections that have not joined count too, so nobody can open them without end. */
const CONNECTIONS_MOST = 64;

/** Only pages from this very server may join, not other web sites a player has open. */
function fromHere(req: IncomingMessage): boolean {
  try {
    return new URL(req.headers.origin ?? '').host === req.headers.host;
  } catch {
    return false;
  }
}

/** Lets players meet on an ordinary web server. */
export function attachPlayers(server: Pick<Server, 'on'>, others: 'refuse' | 'ignore' = 'refuse'): { room: Room; close(): void } {
  const room = new Room();
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 4_096, perMessageDeflate: false });
  const alive = new WeakSet<WebSocket>();
  server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    if ((req.url ?? '').split('?')[0] !== SOCKET_PATH) {
      if (others === 'refuse') socket.destroy();
      return;
    }
    if (!fromHere(req) || sockets.clients.size >= CONNECTIONS_MOST) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      return;
    }
    sockets.handleUpgrade(req, socket, head, (ws) => {
      const visitor = room.enter({
        send: (text) => { if (ws.readyState === ws.OPEN) ws.send(text); },
        close: () => ws.close(),
        waiting: () => ws.bufferedAmount,
      }, performance.now());
      alive.add(ws);
      ws.on('pong', () => alive.add(ws));
      ws.on('message', (data, binary) => {
        if (!binary) room.hear(visitor, String(data), performance.now());
      });
      ws.on('close', () => room.leave(visitor));
      ws.on('error', () => ws.terminate());
    });
  });
  // A computer that went to sleep or lost the Wi-Fi never says goodbye.
  const timer = setInterval(() => {
    for (const ws of sockets.clients) {
      if (!alive.has(ws)) ws.terminate();
      alive.delete(ws);
      if (ws.readyState === ws.OPEN) ws.ping();
    }
  }, CHECK_EVERY);
  timer.unref();
  return {
    room,
    close() {
      clearInterval(timer);
      for (const ws of sockets.clients) ws.terminate();
      sockets.close();
    },
  };
}
