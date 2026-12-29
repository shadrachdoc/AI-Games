import * as THREE from 'three';
import { DOOR_STEPS, DOOR_WIDE, FRONT, HOOD, LOST_MOST, REAR } from './damage.ts';
import { CARS, VAN } from './models.ts';
import { BAY_FRONT, BAY_REAR, JOINTS } from './panels.ts';

/** Measurements the shaders need to bend a car, for the uniform `shell`. */
export function shellOf(model: number): THREE.Vector4[] {
  const { min, max } = CARS[model];
  const j = JOINTS[model];
  return [
    new THREE.Vector4(max[0], max[1], j.hood[0] - 0.05, max[2]),
    new THREE.Vector4(min[2], Math.max(j.trunk[1] + 0.35, min[2] + 0.95), (j.door[0] + j.door[1]) / 2, j.door[1]),
    new THREE.Vector4(j.hood[2] + 0.06, j.hood[0], j.trunk[2] + 0.04, j.trunk[1]),
  ];
}

/**
 * Bends a corner of a car. `harmA` holds the four corners of the car, `harmB` both sides, the roof and the bits of what is lost;
 * a lost part lying about by itself has -1 there. They come with every copy or as a uniform.
 */
const bend = (source: 'attribute' | 'uniform') => /* glsl */ `
  attribute float panel;
  ${source} vec4 harmA;
  ${source} vec4 harmB;
  uniform vec4 shell[3];
  float hashOf(vec3 p) { p = fract(p * 0.3183 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
  /** Lumps about a hand wide, from -1 to 1. */
  float lumps(vec3 p) {
    vec3 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(mix(hashOf(i), hashOf(i + vec3(1, 0, 0)), f.x), mix(hashOf(i + vec3(0, 1, 0)), hashOf(i + vec3(1, 1, 0)), f.x), f.y),
      mix(mix(hashOf(i + vec3(0, 0, 1)), hashOf(i + vec3(1, 0, 1)), f.x), mix(hashOf(i + vec3(0, 1, 1)), hashOf(i + vec3(1, 1, 1)), f.x), f.y), f.z) * 2.0 - 1.0;
  }
  void swing(inout float a, inout float b, float turn) {
    float c = cos(turn), s = sin(turn);
    float t = a * c - b * s;
    b = a * s + b * c;
    a = t;
  }
  /** Returns the bent place, with how battered it is there. */
  vec4 battered(vec3 p, float wheel) {
    if (dot(harmA, vec4(1.0)) + harmB.x + harmB.y + harmB.z + abs(harmB.w) <= 0.0) return panel > ${BAY_FRONT - 0.5} ? vec4(0.0, 0.3, 0.0, 0.0) : vec4(p, 0.0);
    int bits = harmB.w < 0.0 ? 0 : int(harmB.w + 0.5);
    int lost = bits & ${LOST_MOST - 1};
    int part = wheel > 0.5 ? int(wheel + 6.5) : int(panel + 0.5);
    bool gone = part > 0 && ((lost >> part) & 1) == 1;
    if (part == ${BAY_FRONT}) gone = (lost & ${(1 << HOOD) | (1 << FRONT)}) == 0;
    if (part == ${BAY_REAR}) gone = (lost & ${1 << REAR}) == 0;
    if (gone) return vec4(0.0, 0.3, 0.0, 0.0); // all its corners in one point: nothing to see
    if (wheel > 0.5) return vec4(p, 0.0);
    float leftward = smoothstep(-0.7, 0.7, p.x / shell[0].x);
    float ahead = smoothstep(shell[0].z, shell[0].w, p.z), behind = smoothstep(shell[1].y, shell[1].x, p.z);
    float f = mix(harmA.y, harmA.x, leftward), r = mix(harmA.w, harmA.z, leftward);
    float s = p.x > 0.0 ? harmB.x : harmB.y;
    float outer = smoothstep(0.35, 0.95, abs(p.x) / shell[0].x);
    float high = smoothstep(0.62, 0.95, p.y / shell[0].y);
    float dent = exp(-pow((p.z - shell[1].z) / 0.75, 2.0));
    vec3 q = p;
    // Lids spring open before they come off; doors swing on their hinges.
    if (harmB.w >= 0.0) {
      if (part == 1) { float a = smoothstep(0.4, 0.75, (harmA.x + harmA.y) * 0.5) * 0.75; vec2 o = q.zy - shell[2].yx; swing(o.x, o.y, a); q.zy = shell[2].yx + o; }
      if (part == 4) { float a = smoothstep(0.42, 0.78, (harmA.z + harmA.w) * 0.5) * 0.8; vec2 o = q.zy - shell[2].wz; swing(o.x, o.y, -a); q.zy = shell[2].wz + o; }
      if (part == 5 || part == 6) {
        float a = float((bits / ${LOST_MOST} / (part == 5 ? 1 : ${DOOR_STEPS + 1})) & ${DOOR_STEPS}) * ${(DOOR_WIDE / DOOR_STEPS).toFixed(6)}, side = part == 5 ? 1.0 : -1.0;
        vec2 o = vec2(q.x - side * shell[0].x * 0.93, q.z - shell[1].w);
        swing(o.x, o.y, a * side);
        q.x = side * shell[0].x * 0.93 + o.x;
        q.z = shell[1].w + o.y;
      }
    }
    vec3 rough = vec3(lumps(p * 5.0), lumps(p * 5.0 + 7.3), lumps(p * 4.0 + 3.1)) + 0.5 * vec3(lumps(p * 11.0), lumps(p * 11.0 + 5.0), lumps(p * 11.0 + 9.0));
    float bentF = f * pow(ahead, 1.5), bentR = r * pow(behind, 1.5), bentS = s * outer * dent;
    q.z += -bentF * (0.5 + 0.1 * rough.x) + bentR * (0.46 + 0.1 * rough.x);
    q.y += (bentF * 0.16 * sin(3.14 * ahead) + bentR * 0.12 * sin(3.14 * behind)) * smoothstep(0.4, 0.7, p.y) - bentF * 0.05;
    q.x *= 1.0 + 0.05 * (bentF + bentR);
    q.x -= sign(p.x) * bentS * 0.3;
    q.y -= harmB.z * high * (0.26 + 0.08 * rough.y);
    float all = max(max(f * smoothstep(0.05, 0.6, ahead), r * smoothstep(0.05, 0.6, behind)), max(s * outer * mix(0.55, 1.0, dent), harmB.z * high));
    q += rough * smoothstep(0.06, 0.9, max(max(bentF, bentR), max(bentS, harmB.z * high))) * vec3(0.05, 0.055, 0.06);
    return vec4(q, all);
  }`;

const looks = /* glsl */ `
  varying vec3 vRaw;
  varying float vHarm;
  varying float vOpen;
  uniform vec4 livery; // back and front of the white part, height of the lettering, half its length
  uniform sampler2D badge;
  float grain(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float patchy(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(grain(i), grain(i + vec2(1, 0)), f.x), mix(grain(i + vec2(0, 1)), grain(i + vec2(1, 1)), f.x), f.y);
  }
  /** Bright lines between splinters, closer together the harder the blow. */
  float splinters(vec2 p) {
    vec2 i = floor(p);
    float a = 9.0, b = 9.0;
    for (int y = -1; y < 2; y++) for (int x = -1; x < 2; x++) {
      vec2 c = i + vec2(x, y);
      float d = length(c + vec2(grain(c), grain(c + 31.7)) - p);
      if (d < a) { b = a; a = d; } else if (d < b) b = d;
    }
    return b - a;
  }
  float worn = 0.0;
  /** kind: 0 trim, 1 paint, 2 glass. */
  vec4 battle(vec4 c, float kind) {
    if (kind > 0.5 && kind < 1.5 && c.r > 1.5) {
      // Police: a dark car with white doors and roof, or a white van with a blue band; POLICE along both sides.
      vec3 dark = livery.z > 1.0 ? vec3(0.012, 0.035, 0.16) : vec3(0.014, 0.015, 0.018);
      float white = livery.z > 1.0 ? 1.0 - step(0.72, vRaw.y) * step(vRaw.y, 1.0) : step(livery.x, vRaw.z) * step(vRaw.z, livery.y);
      vec2 on = vec2((vRaw.x > 0.0 ? livery.x + livery.y - 2.0 * vRaw.z : 2.0 * vRaw.z - livery.x - livery.y) / (4.0 * livery.w) + 0.5, (vRaw.y - livery.z) / (livery.w * 0.5) + 0.5);
      float ink = texture2D(badge, on).a * step(0.0, on.x) * step(on.x, 1.0) * step(0.0, on.y) * step(on.y, 1.0) * smoothstep(0.55, 0.75, abs(vRaw.x));
      c.rgb = (c.rgb / 8.0) * mix(mix(dark, vec3(0.75), white), dark, ink);
    }
    // Through a hole one looks at the back of the panels beyond: dark in there.
    if (vOpen > 0.5 && !gl_FrontFacing) return vec4(c.rgb * 0.06, c.a);
    if (vHarm < 0.01) return c;
    vec2 at = vec2(vRaw.z + vRaw.x * 0.7, vRaw.y - vRaw.x * 0.25);
    if (kind > 1.5) {
      float gap = splinters(at * 9.0), fine = splinters(at * 23.0);
      float line = (1.0 - smoothstep(0.0, 0.05, gap)) + 0.7 * (1.0 - smoothstep(0.0, 0.06, fine)) * smoothstep(0.3, 0.6, vHarm + patchy(at * 3.0) * 0.3);
      line = clamp(line, 0.0, 1.0) * smoothstep(0.12, 0.3, vHarm);
      worn = line;
      return vec4(mix(c.rgb, vec3(0.55, 0.6, 0.62), line * 0.8 + 0.12 * smoothstep(0.2, 0.5, vHarm)), max(c.a, line * 0.85));
    }
    // Long scratches, rubbed patches down to primer and bare metal, and dirt.
    float streak = patchy(vec2(at.x * 2.5, at.y * 55.0)) * 0.6 + patchy(vec2(at.x * 6.0, at.y * 130.0)) * 0.4;
    float blot = patchy(at * 7.0) * 0.6 + patchy(at * 19.0) * 0.4;
    float scratch = smoothstep(0.82 - vHarm * 0.5, 0.88 - vHarm * 0.42, streak * 0.6 + blot * 0.4);
    float bare = smoothstep(0.95 - vHarm * 0.55, 1.02 - vHarm * 0.5, blot) * step(0.5, kind);
    float dirt = smoothstep(0.25, 1.0, vHarm) * (0.25 + 0.55 * patchy(at * 3.0 + 5.0));
    vec3 under = mix(vec3(0.17, 0.165, 0.16), vec3(0.42, 0.42, 0.43), patchy(at * 40.0));
    worn = max(scratch * 0.8, max(bare, dirt));
    c.rgb = mix(c.rgb, kind > 0.5 ? under : c.rgb * 0.55 + 0.04, scratch * (0.55 + 0.35 * step(0.5, kind)));
    c.rgb = mix(c.rgb, under * 0.8, bare);
    c.rgb = mix(c.rgb, vec3(0.035, 0.03, 0.026), dirt);
    return c;
  }`;
const facets = /* glsl */ `
  if (vHarm > 0.05) {
    vec3 crease = normalize(cross(dFdx(vViewPosition), dFdy(vViewPosition)));
    normal = normalize(mix(normal, crease, smoothstep(0.08, 0.45, vHarm) * 0.85));
  }`;

type Program = Parameters<THREE.Material['onBeforeCompile']>[0];

/** Where each model has its police livery: white from one place to the other, height of the lettering and half its length. */
export function liveryOf(model: number): THREE.Vector4 {
  if (model === VAN) return new THREE.Vector4(-2.1, 0.1, 1.42, 0.95);
  const [back, front] = JOINTS[model].door;
  return new THREE.Vector4(back - 0.02, front + 0.02, 0.62, 0.5);
}
let sheet: THREE.Texture | null = null;
/** The word on police cars: clear where there is no ink. */
export function badge(): THREE.Texture {
  if (sheet) return sheet;
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 128;
  const g = canvas.getContext('2d')!;
  g.fillStyle = '#fff';
  g.font = '900 118px "Arial Black", Arial, sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText('POLICE', 256, 70, 500);
  sheet = new THREE.CanvasTexture(canvas);
  sheet.anisotropy = 8;
  return sheet;
}

/** Adds bending and wear to a material's program. `wheel` and `kind` are GLSL expressions for the wheel number and the sort of surface. */
export function wearProgram(shader: Program, source: 'attribute' | 'uniform', wheel: string, kind: string): void {
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', `#include <common>\n${bend(source)}\nvarying vec3 vRaw;\nvarying float vHarm;\nvarying float vOpen;`)
    .replace('#include <begin_vertex>', `#include <begin_vertex>\nvec4 bent = battered(transformed, ${wheel});\nvRaw = transformed;\nvHarm = bent.w;\nvOpen = harmB.w > 0.5 ? 1.0 : 0.0;\ntransformed = bent.xyz;`);
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', `#include <common>\n${looks}`)
    .replace('#include <color_fragment>', `#include <color_fragment>\ndiffuseColor = battle(diffuseColor, ${kind});`)
    .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>\n${facets}`)
    .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = mix(roughnessFactor, 0.75, worn);');
}

/** The shadow has to bend too, or the crushed nose would stand in the shadow of what it was. */
export function wornShadow(source: 'attribute' | 'uniform', uniforms: Record<string, THREE.IUniform>): THREE.MeshDepthMaterial {
  const material = new THREE.MeshDepthMaterial({ side: THREE.DoubleSide });
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\nattribute vec4 _tag;\n${bend(source)}`)
      .replace('#include <begin_vertex>', '#include <begin_vertex>\ntransformed = battered(transformed, _tag.w).xyz;');
  };
  material.customProgramCacheKey = () => `worn-shadow-${source}`;
  return material;
}
