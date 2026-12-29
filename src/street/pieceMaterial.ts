import * as THREE from 'three';
import type { Shape } from './shape.ts';

/** One material for every piece: what a surface is made of comes with its corners, and its colour with the copy. */
export function pieceMaterial(reflections: THREE.Texture, sheet: THREE.Texture): THREE.Material {
  const material = new THREE.MeshStandardMaterial({ vertexColors: true, envMap: reflections });
  const signs = { value: sheet };
  material.onBeforeCompile = (shader) => {
    shader.uniforms.signs = signs;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
attribute vec4 look;
attribute vec4 paint;
attribute vec2 face;
varying vec4 vLook;
varying vec4 vPaint;
varying vec4 vFace;
varying vec3 vRay;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
vLook = look;
vPaint = paint;
vFace = vec4(face, position.xy);
#ifdef USE_INSTANCING
// The line of sight, as the piece itself sees it.
vec3 sight = (modelMatrix * instanceMatrix * vec4(position, 1.0)).xyz - cameraPosition;
vRay = vec3(dot(sight, normalize(instanceMatrix[0].xyz)), sight.y, dot(sight, normalize(instanceMatrix[2].xyz)));
#endif`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
uniform sampler2D signs;
varying vec4 vLook;
varying vec4 vPaint;
varying vec4 vFace;
varying vec3 vRay;
float dice(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
/** The inside of a shop seen through its window at p: shelves of goods along the back and sides, a wooden floor and lamps. */
vec3 shopRoom(vec2 p, vec3 ray, float shop) {
  vec3 d = normalize(ray);
  d.z = min(d.z, -0.02);
  vec3 lo = vec3(-1.75, 0.0, -4.0), hi = vec3(1.75, 3.0, 0.0);
  vec3 from = vec3(p, 0.0);
  vec3 way = vec3(d.x < 0.0 ? lo.x : hi.x, d.y < 0.0 ? lo.y : hi.y, lo.z) - from;
  vec3 t = way / vec3(abs(d.x) < 1e-4 ? 1e-4 : d.x, abs(d.y) < 1e-4 ? 1e-4 : d.y, d.z);
  float near = min(t.x, min(t.y, t.z));
  vec3 at = from + d * near;
  float fade = 1.0 - 0.12 * -at.z;
  if (near == t.y) {
    if (d.y > 0.0) return mix(vec3(0.16, 0.15, 0.13), vec3(1.0, 0.85, 0.6), step(abs(at.x), 0.35) * step(0.5, fract(at.z * 0.7)));
    return vec3(0.13, 0.075, 0.04) * (0.8 + 0.3 * dice(vec2(floor(at.x * 6.0), shop))) * fade;
  }
  vec2 q = vec2(near == t.z ? at.x : at.z, at.y);
  vec2 cell = vec2(q.x * 5.0, q.y * 2.2);
  vec2 id = floor(cell), f = fract(cell);
  float pick = dice(id + shop * 7.0);
  vec3 goods = (0.08 + 0.3 * dice(id + shop + 1.3)) * mix(vec3(1.0, 0.8, 0.55), mix(vec3(1.0, 0.3, 0.2), vec3(0.35, 0.6, 0.55), step(0.5, dice(id + shop + 2.7))), 0.75 * dice(id + shop + 4.1));
  float thing = step(0.12, f.x) * step(f.x, 0.88) * step(0.1, f.y) * step(f.y, 0.35 + 0.5 * pick) * step(0.15, pick) * step(q.y, 2.3);
  vec3 back = mix(vec3(0.2, 0.17, 0.13), vec3(0.09, 0.055, 0.03), step(f.y, 0.08) * step(q.y, 2.3));
  return mix(back, goods, thing) * fade;
}`)
      .replace('#include <color_fragment>', `#include <color_fragment>
diffuseColor.rgb *= mix(vec3(1.0), vPaint.rgb, vLook.x);
int kind = int(vLook.w + 0.5);
float roughHere = vLook.y;
float code = vPaint.w;
if (kind == 1 && code > 1.99) {
  // Bricks, sixteen to a bay and forty-eight courses to a floor, fading out before they get too small to draw.
  vec2 b = vec2(vFace.z / 3.5 * 16.0, vFace.w / 0.075);
  vec2 w = fwidth(b);
  float row = floor(b.y);
  b.x += 0.5 * mod(row, 2.0);
  vec2 f = fract(b);
  float gap = max(1.0 - smoothstep(0.02, 0.05 + w.x, min(f.x, 1.0 - f.x)), 1.0 - smoothstep(0.05, 0.12 + w.y, min(f.y, 1.0 - f.y)));
  float each = fract(sin(dot(vec2(floor(b.x), row), vec2(12.9898, 78.233))) * 43758.5453);
  diffuseColor.rgb *= mix(1.0, mix(0.84 + 0.28 * each, 1.25, gap), 1.0 - smoothstep(0.25, 0.8, max(w.x, w.y)));
} else if (kind == 2) {
  float tone = mod(code, 2.0);
  float bright = clamp((tone - 0.1) / 0.8, 0.0, 1.0);
  // Tinted by the wall, as the painted windows are, so that the change from one to the other does not show.
  diffuseColor.rgb = vPaint.rgb * (tone < 0.05 ? vec3(0.791, 0.624, 0.305) : pow(vec3(0.75, 1.0, 1.25) * (45.0 + 45.0 * bright) / 255.0, vec3(2.2)));
  // Some have a blind, drawn part of the way down.
  float blind = 1.0 - fract(tone * 37.0) * 0.75;
  if (fract(tone * 91.0) < 0.45 && vFace.y > blind) {
    diffuseColor.rgb = mix(diffuseColor.rgb, vPaint.rgb * vec3(0.4, 0.37, 0.32), 0.5);
    roughHere = 0.3;
  }
} else if (kind == 4) {
  vec2 b = vec2(vFace.x * 14.0, vFace.w * 90.0 + 3.0 * dice(vec2(floor(vFace.x * 14.0), 1.0)));
  diffuseColor.rgb *= mix(1.0, 0.6 + 0.75 * dice(floor(b)), 1.0 - smoothstep(0.3, 1.0, max(fwidth(b.x), fwidth(b.y))));
} else if (kind == 6) {
  // Lettering on the side of a tank, over its paint.
  float cell = mod(code + 0.5, 16.0) - 0.5;
  vec4 ink = textureGrad(signs, (vFace.xy + vec2(mod(cell + 0.5, 4.0) - 0.5, floor((cell + 0.5) / 4.0))) / 4.0, dFdx(vFace.xy) / 4.0, dFdy(vFace.xy) / 4.0);
  diffuseColor.rgb = mix(diffuseColor.rgb, ink.rgb, ink.a);
} else if (kind == 3) {
  vec2 spot = code > 15.5 ? vec2(0.02, 0.5) : vFace.xy;
  code = mod(code + 0.5, 16.0) - 0.5;
  diffuseColor.rgb *= textureGrad(signs, (spot + vec2(mod(code + 0.5, 4.0) - 0.5, floor((code + 0.5) / 4.0))) / 4.0, dFdx(vFace.xy) / 4.0, dFdy(vFace.xy) / 4.0).rgb;
}
// Burnt out: nothing but soot and bare, scorched metal.
bool burnt = code > 31.5;
if (burnt) {
  float soot = dice(floor(vFace.zw * 7.0));
  diffuseColor.rgb = mix(vec3(0.012), vec3(0.06, 0.03, 0.018), soot * soot);
  roughHere = 0.95;
}`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
if (kind == 7 && !burnt) totalEmissiveRadiance += vec3(0.5, 0.006, 0.004) * (code > 15.5 ? 3.0 : 0.4);
if (kind == 5) totalEmissiveRadiance += 0.55 * shopRoom(vFace.zw, vRay, mod(floor(code + 0.5), 16.0));`)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = roughHere;')
      .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = burnt ? 0.1 : vLook.z;');
  };
  return material;
}

/** What the graphics card needs to know about a shape for that material. */
export function pieceGeometry(shape: Shape): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(shape.pos), 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(shape.nor), 3));
  geometry.setAttribute('color', new THREE.BufferAttribute(new Float32Array(shape.col), 3));
  geometry.setAttribute('look', new THREE.BufferAttribute(new Float32Array(shape.look), 4));
  geometry.setAttribute('face', new THREE.BufferAttribute(new Float32Array(shape.uv), 2));
  geometry.setIndex(shape.index);
  return geometry;
}
