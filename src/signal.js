// The followed leaf sends a signal: golden rings ripple out from it, drawn
// on top of everything at a fixed size on screen, so it can be found from
// anywhere, through the foliage, near or far.
import * as THREE from 'three';

export function createSignal() {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(3), 3));
  const uniforms = { uTime: { value: 0 }, uSize: { value: 150 }, uStrength: { value: 0 } };
  const material = new THREE.ShaderMaterial({
    uniforms,
    transparent: true,
    depthTest: false,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    vertexShader: /* glsl */ `
      uniform float uSize;
      void main() {
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        gl_PointSize = uSize;
      }`,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uStrength;
      void main() {
        float r = length(gl_PointCoord - 0.5) * 2.0;
        float a = 0.0;
        // Three rings, each expanding and fading out in turn.
        for (int k = 0; k < 3; k++) {
          float t = fract(uTime * 0.45 + float(k) / 3.0);
          float ring = 1.0 - smoothstep(0.0, 0.045, abs(r - t));
          a += ring * (1.0 - t) * (1.0 - t);
        }
        // A soft core where the leaf is.
        a += 0.35 * (1.0 - smoothstep(0.0, 0.12, r));
        if (a < 0.003) discard;
        gl_FragColor = vec4(vec3(1.0, 0.8, 0.35) * a * uStrength, 1.0);
      }`,
  });
  const points = new THREE.Points(geometry, material);
  points.frustumCulled = false;
  points.renderOrder = 10;

  return {
    object: points,
    /** Put the signal at a point; strength 0 hides it. */
    update(position, time, strength, pixelRatio) {
      points.position.copy(position);
      uniforms.uTime.value = time;
      uniforms.uStrength.value = strength;
      uniforms.uSize.value = 150 * pixelRatio;
      points.visible = strength > 0.01;
    },
  };
}
