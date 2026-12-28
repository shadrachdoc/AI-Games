import * as THREE from 'three';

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
  const material = new THREE.MeshLambertMaterial({ vertexColors: true });
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = patch(shader.vertexShader);
    shader.fragmentShader = patch(shader.fragmentShader);
  };
  return material;
}
