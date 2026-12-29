import * as THREE from 'three';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';
import { installShading } from './shading.ts';
import { measureSky, type Rgb, type SkyLight, surroundings } from './skyLight.ts';

const SKY = 'assets/kloofendal_38d_partly_cloudy_puresky.hdr';
/** The photographed sun shines through thin cloud; this is about what gets through on a clear day. */
const SUN_BOOST = 1.9;
/** Turns the sun's near-white into afternoon light, at the same brightness. */
const WARMTH: Rgb = [1.16, 0.98, 0.74];
/** Share of light that average ground throws back. */
const GROUND: Rgb = [0.17, 0.165, 0.14];

export interface Daylight {
  sun: THREE.Vector3;
  sunlight: THREE.Color;
  /** For reflections. */
  reflections: THREE.Texture;
  dome: THREE.Mesh;
}

/** Reads the sky picture. Has to be done before any material is used, as it sets up how they are lit. */
export async function loadDaylight(renderer: THREE.WebGLRenderer): Promise<Daylight> {
  const picture = await new HDRLoader().setDataType(THREE.FloatType).loadAsync(import.meta.env.BASE_URL + SKY);
  const { data, width, height } = picture.image as unknown as { data: Float32Array; width: number; height: number };
  let sky = measureSky(data, width, height);
  // Scaled so that a white sheet lying in the sun has a brightness of 1.
  const warm = sky.sunlight.map((v, c) => v * WARMTH[c] * SUN_BOOST);
  const total = [0, 1, 2].map((c) => warm[c] * sky.sun.y + sky.skylight[c]);
  const scale = Math.PI / (0.2126 * total[0] + 0.7152 * total[1] + 0.0722 * total[2]);
  for (let i = 0; i < data.length; i++) if (i % 4 !== 3) data[i] *= scale;
  sky = scaled(sky, scale);

  const ground = total.map((v, c) => (v * scale * GROUND[c]) / Math.PI) as Rgb;
  const around = surroundings(data, width, height, sky, ground);
  const generator = new THREE.PMREMGenerator(renderer);
  const picture2 = halfFloat(around.data, around.w, around.h, 1_000);
  picture2.mapping = THREE.EquirectangularReflectionMapping;
  const reflections = generator.fromEquirectangular(picture2).texture;
  generator.dispose();
  picture2.dispose();
  picture.dispose();

  installShading(sky, around.harmonics);
  return {
    sun: sky.sun,
    sunlight: new THREE.Color(...(warm.map((v) => v * scale) as Rgb)),
    reflections,
    dome: createDome(halfFloat(data, width, height, 60)),
  };
}

const scaled = (s: SkyLight, k: number): SkyLight => {
  const by = (c: Rgb) => c.map((v) => v * k) as Rgb;
  return { sun: s.sun, sunlight: by(s.sunlight), skylight: by(s.skylight), horizon: by(s.horizon), glow: by(s.glow), limit: s.limit * k };
};

function halfFloat(data: Float32Array, w: number, h: number, most: number): THREE.DataTexture {
  const half = new Uint16Array(data.length);
  for (let i = 0; i < data.length; i++) half[i] = THREE.DataUtils.toHalfFloat(Math.min(most, data[i]));
  const map = new THREE.DataTexture(half, w, h, THREE.RGBAFormat, THREE.HalfFloatType);
  map.minFilter = map.magFilter = THREE.LinearFilter;
  map.wrapS = THREE.RepeatWrapping;
  map.flipY = true;
  map.needsUpdate = true;
  return map;
}

/** The photographed sky, which always surrounds the camera, sinking into the haze at the horizon. */
function createDome(map: THREE.Texture): THREE.Mesh {
  const material = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: { map: { value: map } },
    vertexShader: 'varying vec3 dir; void main() { dir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `uniform sampler2D map; varying vec3 dir;
      #include <common>
      #define USE_FOG
      #include <fog_pars_fragment>
      void main() {
        vec3 d = normalize(dir);
        vec2 uv = vec2(atan(d.z, d.x) * RECIPROCAL_PI2 + 0.5, asin(clamp(d.y, -1.0, 1.0)) * RECIPROCAL_PI + 0.5);
        vec3 sky = textureLod(map, uv, 0.0).rgb;
        gl_FragColor = vec4(mix(sky, hazeColor(d), hazeOf(d, 1.0e6)), 1.0);
      }`,
  });
  const dome = new THREE.Mesh(new THREE.SphereGeometry(300_000, 48, 32), material);
  dome.renderOrder = 1; // last, only where nothing else is
  dome.frustumCulled = false;
  return dome;
}
