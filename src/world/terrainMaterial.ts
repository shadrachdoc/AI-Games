import * as THREE from 'three';
import { SEED } from '../config.ts';
import { hash } from './noise.ts';

const useCentroid = (glsl: string) => glsl.replace(/^(\s*)varying /gm, '$1centroid varying ');

const patch = (glsl: string) =>
  useCentroid(glsl).replace(/#include <(\w+_pars_(?:vertex|fragment))>/g, (_, name: string) =>
    useCentroid(THREE.ShaderChunk[name as keyof typeof THREE.ShaderChunk]),
  );

/**
 * Terrain seen edge-on at the horizon showed dark specks: anti-aliasing evaluates colour,
 * fog and normals at pixel centres, which can lie outside a sliver triangle. Centroid
 * sampling keeps those values inside the triangle.
 */
export function createTerrainMaterial(): THREE.Material {
  const blades = grassSheet();
  const material = new THREE.MeshLambertMaterial({ vertexColors: true });
  material.onBeforeCompile = (shader) => {
    shader.uniforms.blades = { value: blades };
    shader.vertexShader = patch(shader.vertexShader
      .replace('#include <common>', '#include <common>\n  varying vec2 vGround;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\n  vGround = position.xz;'));
    // Green ground is mottled like a meadow, so that it carries on where the blades of grass stop.
    shader.fragmentShader = patch(shader.fragmentShader
      .replace('#include <common>', '#include <common>\n  varying vec2 vGround;\n  uniform sampler2D blades;')
      .replace('#include <color_fragment>', /* glsl */ `#include <color_fragment>
      float green = smoothstep(1.0, 1.35, diffuseColor.g / max(diffuseColor.r, 0.001));
      float fine = texture2D(blades, vGround / 6.25).r, broad = texture2D(blades, vGround / 62.5).r;
      diffuseColor.rgb *= mix(1.0, (0.45 + 1.1 * fine) * (0.7 + 0.6 * broad), green);
      diffuseColor.r *= 1.0 + (broad - 0.5) * 0.35 * green;`));
  };
  return material;
}

/** Short dark and light strokes in every direction, averaging half brightness. */
function grassSheet(): THREE.Texture {
  const n = 256;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = n;
  const g = canvas.getContext('2d')!;
  let k = 0;
  const r = () => hash(k++, 9, SEED + 64) / 2 ** 32;
  g.fillStyle = '#808080';
  g.fillRect(0, 0, n, n);
  for (let i = 0; i < 9_000; i++) {
    g.strokeStyle = r() < 0.5 ? 'rgb(0 0 0 / 22%)' : 'rgb(255 255 255 / 22%)';
    const [x, y, dx, dy] = [r() * n, r() * n, (r() - 0.5) * 7, (r() - 0.5) * 12];
    // Drawn again on the other side where it crosses the edge, so that the sheet repeats.
    for (const ox of [0, x + dx < 0 ? n : x + dx > n ? -n : 0]) for (const oy of [0, y + dy < 0 ? n : y + dy > n ? -n : 0]) {
      g.beginPath();
      g.moveTo(x + ox, y + oy);
      g.lineTo(x + ox + dx, y + oy + dy);
      g.stroke();
    }
  }
  const map = new THREE.CanvasTexture(canvas);
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.anisotropy = 4;
  return map;
}
