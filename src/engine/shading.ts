import { ShaderChunk, type SphericalHarmonics3 } from 'three';
import type { Rgb, SkyLight } from './skyLight.ts';

export const CASCADES = 4;
/**
 * The near part of the scene is drawn first, into this share of the depth buffer, and the far part behind it into the rest.
 * So whatever is hidden costs nothing. Shadow maps are drawn along with the near part and share its range.
 */
export const NEAR_DEPTHS = 0.9;
/** Metres over which haze dims the view to a third, at sea level, and the height at which the air is a third as thick. */
const VISIBILITY = 30_000;
const THICKNESS = 2_500;

const vec = (c: Rgb | { x: number; y: number; z: number }) => `vec3(${(Array.isArray(c) ? c : [c.x, c.y, c.z]).map((v) => v.toFixed(5)).join(', ')})`;

/** Replaces a part of three.js's own shaders, and says so if a new version no longer has it. */
function swap(name: keyof typeof ShaderChunk, from: string, to: string, until?: string): void {
  const text = ShaderChunk[name];
  const start = text.indexOf(from);
  const end = until ? text.indexOf(until, start) : start + from.length;
  if (start < 0 || end < start) throw new Error(`three.js changed its shader part ${name}`);
  ShaderChunk[name] = text.slice(0, start) + to + text.slice(end);
}

/**
 * Changes the lighting of every built-in material: one sun with cascaded shadows, light from
 * the photographed sky for every direction a surface can face, and haze that thins out with height and glows towards the sun.
 */
export function installShading(sky: SkyLight, around: SphericalHarmonics3): void {
  // All the cascades belong to the first light; the others only carry their shadow maps.
  ShaderChunk.shadowmap_pars_fragment += /* glsl */ `
#if defined(USE_SHADOWMAP) && NUM_DIR_LIGHT_SHADOWS > 0
  uniform mat4 directionalShadowMatrix[ NUM_DIR_LIGHT_SHADOWS ];
  // Leaves overlap many times over and are too busy to show the difference.
  #ifdef FEW_TAPS
    #define SUN_TAPS 2
  #else
    #define SUN_TAPS 7
  #endif
  float sunTaps(sampler2DShadow map, vec3 at, float radius, float phi) {
    float lit = 0.0;
    for (int i = 0; i < SUN_TAPS; i++) lit += textureLod(map, vec3(at.xy + vogelDiskSample(i, SUN_TAPS, phi) * radius, at.z), 0.0);
    return lit / float(SUN_TAPS);
  }
  /** Share of the sun that arrives: the finest cascade that covers this point, blending into the next at its edge. */
  float sunArriving(vec3 place, vec3 n) {
    float phi = interleavedGradientNoise(gl_FragCoord.xy) * PI2;
    float lit = 0.0, left = 1.0, edge, part;
    vec3 at;
    #define CASCADE(i) \\
      if (left > 0.01) { \\
        at = (directionalShadowMatrix[i] * vec4(place + n * directionalLightShadows[i].shadowNormalBias, 1.0)).xyz; \\
        edge = max(abs(at.x - 0.5), abs(at.y - 0.5)) * 2.0; \\
        if (edge < 0.99) { \\
          part = left * (1.0 - smoothstep(0.85, 0.98, edge)); \\
          at.z = (at.z + directionalLightShadows[i].shadowBias) * ${NEAR_DEPTHS.toFixed(3)}; \\
          lit += part * sunTaps(directionalShadowMap[i], at, directionalLightShadows[i].shadowRadius, phi); \\
          left -= part; \\
        } \\
      }
    CASCADE(0)
    #if NUM_DIR_LIGHT_SHADOWS > 3
    CASCADE(1)
    CASCADE(2)
    CASCADE(3)
    #endif
    return lit + left;
  }
#endif
`;
  // Shadow places are worked out for each pixel from its place in the haze, so corners have nothing extra to carry.
  swap('shadowmap_pars_fragment', 'varying vec4 vDirectionalShadowCoord[ NUM_DIR_LIGHT_SHADOWS ];', '');
  ShaderChunk.shadowmap_pars_vertex = ShaderChunk.shadowmap_vertex = '';
  swap('lights_fragment_begin', '#if ( NUM_DIR_LIGHTS > 0 ) && defined( RE_Direct )', /* glsl */ `
#if ( NUM_DIR_LIGHTS > 0 ) && defined( RE_Direct )
  vec3 worldNormal = geometryNormal * mat3( viewMatrix );
  getDirectionalLightInfo( directionalLights[ 0 ], directLight );
  #if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 0
  if ( receiveShadow && dot( geometryNormal, directLight.direction ) > 0.0 ) directLight.color *= sunArriving( cameraPosition + vHaze, worldNormal );
  #endif
  RE_Direct( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );
#endif
`, '#if ( NUM_RECT_AREA_LIGHTS > 0 )');
  const c = around.coefficients.map(vec);
  ShaderChunk.lights_pars_begin += /* glsl */ `
vec3 skyLight(vec3 n) {
  return max(vec3(0.0), ${c[0]} * 0.886227 + 2.0 * 0.511664 * (${c[1]} * n.y + ${c[2]} * n.z + ${c[3]} * n.x)
    + 2.0 * 0.429043 * (${c[4]} * n.x * n.y + ${c[5]} * n.y * n.z + ${c[7]} * n.x * n.z)
    + ${c[6]} * (0.743125 * n.z * n.z - 0.247708) + ${c[8]} * 0.429043 * (n.x * n.x - n.y * n.y));
}
`;
  swap('lights_fragment_begin', 'getAmbientLightIrradiance( ambientLightColor );', 'skyLight( worldNormal );');
  // That is all of the sky's soft light; the reflection map is only for reflections.
  swap('lights_fragment_maps', 'irradiance += getIBLIrradiance( geometryNormal );', '');

  ShaderChunk.fog_pars_vertex = '#ifdef USE_FOG\n  varying vec3 vHaze;\n#endif\n';
  ShaderChunk.fog_vertex = '#ifdef USE_FOG\n  vHaze = mvPosition.xyz * mat3( viewMatrix );\n#endif\n';
  ShaderChunk.fog_pars_fragment = /* glsl */ `
#ifdef USE_FOG
  varying vec3 vHaze;
  /** Share of the view lost in haze over a distance; the air gets thinner with height. */
  float hazeOf(vec3 dir, float far) {
    float rise = clamp(dir.y * far / ${THICKNESS.toFixed(1)}, -30.0, 1.0e6);
    float column = abs(rise) > 0.001 ? (1.0 - exp(-rise)) / rise : 1.0;
    return 1.0 - exp(-far / ${VISIBILITY.toFixed(1)} * exp(-max(cameraPosition.y, 0.0) / ${THICKNESS.toFixed(1)}) * column);
  }
  vec3 hazeColor(vec3 dir) {
    float towards = max(0.0, dot(normalize(dir.xz + 1.0e-5), normalize(${vec(sky.sun)}.xz)));
    return mix(${vec(sky.horizon)}, ${vec(sky.glow)}, towards * towards * towards);
  }
#endif
`;
  ShaderChunk.fog_fragment = /* glsl */ `
#ifdef USE_FOG
  float hazeFar = length(vHaze);
  vec3 hazeDir = vHaze / hazeFar;
  gl_FragColor.rgb = mix(gl_FragColor.rgb, hazeColor(hazeDir), hazeOf(hazeDir, hazeFar));
#endif
`;
}
