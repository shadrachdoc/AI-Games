import { defineConfig } from 'vite';
import { attachPlayers } from './server/attach.ts';

export default defineConfig({
  plugins: [{
    // Lets several tabs play together on `npm run dev` too.
    name: 'players',
    configureServer(server) {
      if (server.httpServer) attachPlayers(server.httpServer as Parameters<typeof attachPlayers>[0], 'ignore');
    },
  }],
});
