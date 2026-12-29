import * as THREE from 'three';
import { NEAR_DEPTHS } from './shading.ts';

/** Exposure of the film, set for a street that is half in the sun. */
const EXPOSURE = 1.6;
/** Things this close to each other shade each other from the sky, in metres. */
const AO_REACH = 2.6;
const AO_FAR = 220;

const FULL_SCREEN = 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';

const GRAIN = 'float grain(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }';

const AO = /* glsl */ `
  uniform highp sampler2D depths;
  uniform vec2 pixel; // of the full picture
  uniform vec2 slope; // half the width and height of the view at 1 m
  uniform vec2 range; // near, far
  varying vec2 vUv;
  #include <common>
  ${GRAIN}
  float far(vec2 uv) {
    float d = min(textureLod(depths, uv, 0.0).r / ${NEAR_DEPTHS.toFixed(3)}, 1.0);
    return range.x * range.y / (range.y - d * (range.y - range.x));
  }
  vec3 place(vec2 uv, float z) { return vec3((uv * 2.0 - 1.0) * slope * z, -z); }
  void main() {
    float z = far(vUv);
    if (z > ${AO_FAR.toFixed(1)}) { gl_FragColor = vec4(1.0, z, 0.0, 1.0); return; }
    vec3 p = place(vUv, z);
    // The surface's direction, from whichever neighbours lie on the same surface.
    vec2 dx = vec2(pixel.x, 0.0), dy = vec2(0.0, pixel.y);
    vec3 r = place(vUv + dx, far(vUv + dx)) - p, l = p - place(vUv - dx, far(vUv - dx));
    vec3 u = place(vUv + dy, far(vUv + dy)) - p, d = p - place(vUv - dy, far(vUv - dy));
    vec3 n = normalize(cross(abs(r.z) < abs(l.z) ? r : l, abs(u.z) < abs(d.z) ? u : d));
    vec2 reach = min(vec2(${AO_REACH.toFixed(2)} / z) / (2.0 * slope), vec2(0.22));
    float turn = grain(gl_FragCoord.xy) * PI2;
    float shade = 0.0;
    for (int i = 0; i < 9; i++) {
      float t = (float(i) + 0.5) / 9.0;
      float a = turn + float(i) * 2.39996;
      vec2 uv = vUv + vec2(cos(a), sin(a)) * reach * t * t;
      vec3 v = place(uv, far(uv)) - p;
      float dd = dot(v, v);
      float fade = max(0.0, 1.0 - dd / ${(AO_REACH * AO_REACH).toFixed(3)});
      shade += fade * max(0.0, dot(v, n) - 0.004 * z - 0.01) / sqrt(dd + 0.0004);
    }
    float ao = max(0.0, 1.0 - shade * (2.1 / 9.0));
    gl_FragColor = vec4(mix(ao, 1.0, smoothstep(${(AO_FAR * 0.5).toFixed(1)}, ${AO_FAR.toFixed(1)}, z)), z, 0.0, 1.0);
  }`;

const DEVELOP = /* glsl */ `
  uniform sampler2D scene;
  uniform sampler2D shade;
  uniform highp sampler2D depths;
  uniform vec2 coarse; // pixel of the shade picture
  uniform vec2 range;
  uniform float aoOn;
  uniform vec2 slope;
  uniform vec4 fire; // place as the camera sees it, and strength
  varying vec2 vUv;
  #include <common>
  ${GRAIN}
  #include <tonemapping_pars_fragment>
  void main() {
    vec3 c = textureLod(scene, vUv, 0.0).rgb;
    float d = min(textureLod(depths, vUv, 0.0).r / ${NEAR_DEPTHS.toFixed(3)}, 1.0);
    float z = range.x * range.y / (range.y - d * (range.y - range.x));
    if (aoOn > 0.5 && z < ${AO_FAR.toFixed(1)}) {
      // Smoothed over neighbours at the same depth, so nothing bleeds over edges.
      float sum = 0.0, all = 0.0;
      for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
        vec2 s = textureLod(shade, vUv + vec2(x, y) * coarse, 0.0).rg;
        float w = 1.0 / (0.02 + abs(s.g - z) / z * 8.0);
        sum += s.r * w;
        all += w;
      }
      // It takes away light from the sky, not from the sun.
      float sunny = smoothstep(0.12, 0.6, luminance(c));
      c *= mix(sum / all, 1.0, sunny * 0.65);
    }
    if (fire.w > 0.0) {
      // Firelight on everything around an explosion, weaker with distance.
      vec3 p = vec3((vUv * 2.0 - 1.0) * slope * z, -z);
      vec3 to = fire.xyz - p;
      float away = dot(to, to);
      // Only what faces the fire; which way a surface faces shows in how its depth changes.
      vec3 face = cross(dFdx(p), dFdy(p));
      float facing = clamp(dot(face, to) / max(1e-6, length(face) * sqrt(away)) * 0.9 + 0.1, 0.0, 1.0);
      if (z < 600.0) c += c * vec3(1.0, 0.42, 0.12) * fire.w * 20.0 * facing / (1.0 + 2.0 * luminance(c)) / (1.0 + away / 420.0);
      c += vec3(1.0, 0.5, 0.2) * max(0.0, fire.w - 0.4) * 0.5 / (1.0 + dot(fire.xyz, fire.xyz) / 4000.0);
    }
    c = ACESFilmicToneMapping(c);
    c = mix(pow(c, vec3(0.41666)) * 1.055 - 0.055, c * 12.92, vec3(lessThanEqual(c, vec3(0.0031308))));
    // A trace of noise hides the steps in smooth skies.
    gl_FragColor = vec4(c + (grain(gl_FragCoord.xy) - 0.5) / 255.0, 1.0);
  }`;

/** Takes the picture in full brightness range, adds ambient occlusion and develops it like film. */
export class Picture {
  /** Draw the scene in here. */
  readonly target: THREE.WebGLRenderTarget;
  ao = true;
  /** A fire that lights its surroundings: where the camera sees it, and how strong it is. */
  readonly fire = new THREE.Vector4();
  private readonly renderer: THREE.WebGLRenderer;
  private readonly shade = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, format: THREE.RGFormat, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false });
  private readonly occlusion: THREE.ShaderMaterial;
  private readonly develop: THREE.ShaderMaterial;
  private readonly quad: THREE.Mesh;
  private readonly stage = new THREE.Scene();
  private readonly camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

  constructor(renderer: THREE.WebGLRenderer) {
    this.renderer = renderer;
    const depthTexture = new THREE.DepthTexture(1, 1, THREE.UnsignedIntType);
    this.target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.UnsignedInt101111Type, format: THREE.RGBFormat, samples: 4, depthTexture });
    const plain = { depthTest: false, depthWrite: false, vertexShader: FULL_SCREEN };
    this.occlusion = new THREE.ShaderMaterial({
      ...plain, fragmentShader: AO,
      uniforms: { depths: { value: depthTexture }, pixel: { value: new THREE.Vector2() }, slope: { value: new THREE.Vector2() }, range: { value: new THREE.Vector2() } },
    });
    this.develop = new THREE.ShaderMaterial({
      ...plain, fragmentShader: DEVELOP,
      uniforms: {
        scene: { value: this.target.texture }, shade: { value: this.shade.texture }, depths: { value: depthTexture }, aoOn: { value: 1 }, slope: this.occlusion.uniforms.slope, fire: { value: this.fire },
        coarse: { value: new THREE.Vector2() }, range: this.occlusion.uniforms.range, toneMappingExposure: { value: EXPOSURE },
      },
    });
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.develop);
    this.quad.frustumCulled = false;
    this.stage.add(this.quad);
  }

  setSize(): void {
    const { x, y } = this.renderer.getDrawingBufferSize(new THREE.Vector2());
    this.target.setSize(x, y);
    this.shade.setSize(Math.ceil(x / 2), Math.ceil(y / 2));
    this.occlusion.uniforms.pixel.value.set(1 / x, 1 / y);
    this.develop.uniforms.coarse.value.set(2 / x, 2 / y);
  }

  /** Puts the finished picture on the screen; `near` and `far` are those of the nearer part of the scene. */
  show(camera: THREE.PerspectiveCamera, near: number, far: number): void {
    const half = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
    this.occlusion.uniforms.slope.value.set(half * camera.aspect, half);
    this.occlusion.uniforms.range.value.set(near, far);
    this.develop.uniforms.aoOn.value = Number(this.ao);
    if (this.ao) this.fill(this.occlusion, this.shade);
    this.fill(this.develop, null);
  }

  private fill(material: THREE.ShaderMaterial, target: THREE.WebGLRenderTarget | null): void {
    this.quad.material = material;
    this.renderer.setRenderTarget(target);
    this.renderer.render(this.stage, this.camera);
  }
}
