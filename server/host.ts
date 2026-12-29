import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { BlockList, isIPv4 } from 'node:net';
import { networkInterfaces } from 'node:os';
import path from 'node:path';
import { attachPlayers } from './attach.ts';

/** Serves the finished game to everyone on the same network: node server/host.ts [port] [folder] [address] */
const port = Number(process.argv[2] ?? 7777);
const root = path.resolve(process.argv[3] ?? 'dist');
const address = process.argv[4] ?? '0.0.0.0';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.wasm': 'application/wasm',
  '.glb': 'model/gltf-binary', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml',
};

/** Home networks only: never answers someone on the internet. */
const home = new BlockList();
for (const [net, bits] of [['10.0.0.0', 8], ['172.16.0.0', 12], ['192.168.0.0', 16], ['169.254.0.0', 16], ['127.0.0.0', 8]] as const) home.addSubnet(net, bits);
const isHome = (ip = '') => {
  const plain = ip.replace(/^::ffff:/, '');
  return plain === '::1' || (isIPv4(plain) && home.check(plain));
};

const server = createServer(async (req, res) => {
  const refuse = (code: number) => res.writeHead(code).end();
  if (req.method !== 'GET' && req.method !== 'HEAD') return refuse(405);
  let name: string;
  try {
    name = decodeURIComponent((req.url ?? '/').split('?')[0]);
  } catch {
    return refuse(400);
  }
  if (name.includes('\0')) return refuse(400);
  const file = path.join(root, name.endsWith('/') ? `${name}index.html` : name);
  const inside = path.relative(root, file);
  if (inside.startsWith('..') || path.isAbsolute(inside)) return refuse(404);
  const info = await stat(file).catch(() => null);
  if (!info?.isFile()) return refuse(404);
  res.writeHead(200, {
    'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream',
    'content-length': info.size,
    'x-content-type-options': 'nosniff',
    // Files with a fingerprint in the name never change.
    'cache-control': /-[\w-]{8}\.\w+$/.test(file) ? 'public, max-age=31536000, immutable' : 'no-cache',
  });
  if (req.method === 'HEAD') return res.end();
  createReadStream(file).on('error', () => res.destroy()).pipe(res);
});
server.on('connection', (socket) => {
  if (!isHome(socket.remoteAddress)) socket.destroy();
});
attachPlayers(server);

/** This computer's addresses, real network cards before the pretend ones of virtual machines. */
function addresses(): string[] {
  const pretend = /vEthernet|VMware|VirtualBox|vboxnet|docker|WSL|Local Area Connection\*|Bluetooth|Tailscale|ZeroTier/i;
  return Object.entries(networkInterfaces())
    .flatMap(([name, list]) => (list ?? []).filter((a) => a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254.')).map((a) => ({ ip: a.address, pretend: pretend.test(name) })))
    .filter((a, _, all) => !a.pretend || all.every((b) => b.pretend))
    .map((a) => a.ip);
}

server.on('error', (e: NodeJS.ErrnoException) => {
  console.error(e.code === 'EADDRINUSE' ? `Port ${port} is already in use. Is the game already being hosted in another window?` : e.message);
  process.exit(1);
});
server.listen(port, address, () => {
  console.log('\n  The game is open for players.\n');
  console.log(`  On this computer:        http://localhost:${port}/`);
  for (const ip of address === '0.0.0.0' ? addresses() : []) console.log(`  Others on the same Wi-Fi: http://${ip}:${port}/`);
  console.log('\n  Keep this window open while you play. Ctrl+C stops the game for everyone.\n');
});
