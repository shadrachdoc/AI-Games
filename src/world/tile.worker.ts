import { buildTile } from './buildTile.ts';
import { type LandPlan, usePlan } from './plan.ts';

export type TileRequest = { plan: LandPlan } | { level: number; ix: number; iz: number };

self.onmessage = (e: MessageEvent<TileRequest>) => {
  if ('plan' in e.data) {
    usePlan(e.data.plan);
    return;
  }
  const tile = buildTile(e.data.level, e.data.ix, e.data.iz);
  const transfer: ArrayBuffer[] = [];
  for (const part of [tile, tile.city, tile.water]) {
    if (part) for (const v of Object.values(part)) if (ArrayBuffer.isView(v)) transfer.push(v.buffer as ArrayBuffer);
  }
  self.postMessage(tile, { transfer });
};
