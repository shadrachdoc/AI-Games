import { buildTile } from './buildTile.ts';
import type { LandPlan } from './plan.ts';
import { useWorld } from './world.ts';

export type TileRequest = { plan: LandPlan } | { level: number; ix: number; iz: number };

self.onmessage = (e: MessageEvent<TileRequest>) => {
  if ('plan' in e.data) {
    useWorld(e.data.plan);
    return;
  }
  const tile = buildTile(e.data.level, e.data.ix, e.data.iz);
  const transfer: ArrayBuffer[] = [];
  for (const part of [tile, tile.city, tile.roads, tile.water, tile.street, tile.grass]) {
    if (part) for (const v of Object.values(part)) if (ArrayBuffer.isView(v)) transfer.push(v.buffer as ArrayBuffer);
  }
  self.postMessage(tile, { transfer });
};
