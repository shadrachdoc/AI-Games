import * as THREE from 'three';

export const HORIZON = new THREE.Color(0xb9cfe2);
const ZENITH = new THREE.Color(0x3f78b8);

/** A sky dome that always surrounds the camera, paler towards the horizon to match the haze. */
export function createSky(): THREE.Mesh {
  const material = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: { horizon: { value: HORIZON }, zenith: { value: ZENITH } },
    vertexShader: 'varying vec3 dir; void main() { dir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `uniform vec3 horizon; uniform vec3 zenith; varying vec3 dir;
      void main() {
        float t = 1.0 - pow(1.0 - clamp(normalize(dir).y, 0.0, 1.0), 3.0);
        gl_FragColor = vec4(mix(horizon, zenith, t), 1.0);
        #include <colorspace_fragment>
      }`,
  });
  const sky = new THREE.Mesh(new THREE.SphereGeometry(300_000, 32, 24), material);
  sky.renderOrder = -1;
  sky.frustumCulled = false;
  return sky;
}
