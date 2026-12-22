// All branches as one mesh, built once. Growth runs on the GPU:
// every vertex knows its centreline point, its outward direction, its full
// radius and its depth, and the shader works out from the current depth
// (uNow) how thick it is (0 = not grown yet), and whether it is a green
// shoot, a young twig or barked wood. Old wood gets gnarled: the trunk
// flutes into twisted ridges and grooves, burls swell out, bark turns grey,
// deeply fissured and mossy near the ground. Young wood bends more in the wind.
//
// Bark is procedural: cellular (Voronoi) noise evaluated per pixel on the
// branch's own cylinder coordinates gives bark plates split by fissures, and
// the lighting is bent by the noise's screen-space slope. No textures, no
// seams, sharp at any distance.
import * as THREE from 'three';
import { leafLight } from './leaves.js';
import { GROWTH } from './growth.js';
import { windUniforms, WIND_GLSL } from '../wind.js';
import { createRandom } from '../random.js';

export function createTreeMesh(branches) {
  const uniforms = {
    uNow: { value: 0 },
    uTipLen: { value: GROWTH.tipLength },
    uSpan: { value: GROWTH.thickenSpan },
    uMinThick: { value: GROWTH.minThickness },
    uThickPow: { value: GROWTH.thickenPower },
    uTwig0: { value: GROWTH.twig0 },
    uTwig1: { value: GROWTH.twig1 },
    uBark0: { value: GROWTH.bark0 },
    uBark1: { value: GROWTH.bark1 },
    uShoot: { value: new THREE.Color('#7fb04a') },
    uTwigColor: { value: new THREE.Color('#7a5a3c') },
    uWeathered: { value: new THREE.Color('#a8a396') },
    uMoss: { value: new THREE.Color('#5d7a2c') },
    uBarkDark: { value: new THREE.Color('#2e2822') },
    uBarkPlate: { value: new THREE.Color('#7a6f60') },
    uLichen: { value: new THREE.Color('#9fa98a') },
    uCrown: leafLight.uCrown,
    uSnow: { value: 0 },
    uUpView: { value: new THREE.Vector3(0, 1, 0) },
    uVein: { value: 1 },
    ...windUniforms,
  };

  const geometry = buildGeometry(branches);

  // Double-sided as a backstop: any opening shows dark heartwood, not sky.
  const material = new THREE.MeshStandardMaterial({ roughness: 0.95, metalness: 0, side: THREE.DoubleSide });
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader =
      VERTEX_HEADER +
      shader.vertexShader.replace('#include <beginnormal_vertex>', NORMAL_VERTEX).replace('#include <begin_vertex>', GROW_VERTEX);
    shader.fragmentShader =
      FRAGMENT_HEADER +
      shader.fragmentShader
        .replace('#include <map_fragment>', COLOR_FRAGMENT)
        .replace('#include <roughnessmap_fragment>', ROUGHNESS_FRAGMENT)
        .replace('#include <normal_fragment_maps>', BARK_NORMAL_FRAGMENT)
        .replace('#include <emissivemap_fragment>', VEIN_FRAGMENT);
  };

  // Shadows must see the same grown shape.
  const depthMaterial = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
  depthMaterial.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = VERTEX_HEADER + shader.vertexShader.replace('#include <begin_vertex>', GROW_VERTEX);
  };

  const mesh = new THREE.Mesh(geometry, material);
  mesh.customDepthMaterial = depthMaterial;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.frustumCulled = false;

  return {
    mesh,
    setDepth(depth) {
      uniforms.uNow.value = depth;
    },
    /**
     * The path from the trunk to the followed species glows faintly gold,
     * with pulses of light running along it toward the leaf: a bridge from
     * the whole tree down to one leaf.
     */
    setLineage(lineageBranches) {
      const line = geometry.attributes.aLine;
      line.array.fill(0);
      for (const br of lineageBranches) if (br) line.array.fill(1, br.vStart, br.vStart + br.vCount);
      line.needsUpdate = true;
    },
    /** Snow cover 0..1 and the world's up direction in view space. */
    setSnow(amount, upView) {
      uniforms.uSnow.value = amount;
      uniforms.uUpView.value.copy(upView);
    },
  };
}

const VERTEX_HEADER = /* glsl */ `
attribute float aDepth;
attribute float aRadius;
attribute float aAngle;
attribute float aPath;
attribute float aLine;
varying float vLine;
varying float vPath;
attribute float aBarkR;
attribute vec2 aBurl;
attribute vec3 aTangent;
uniform float uNow;
uniform float uTipLen;
uniform float uSpan;
uniform float uMinThick;
uniform float uThickPow;
varying float vAge;
varying float vHeight;
varying float vGroove;
varying vec3 vBarkP;
varying float vWoodAO;
uniform vec4 uCrown;
${WIND_GLSL}

// Twisted fluting: lobes around the trunk that spiral along the path
// from the seed. Returns (offset, d offset / d angle).
vec2 flutes(float a, float p) {
  float l1 = 2.0 * a + 0.45 * p + 1.3;
  float l2 = 3.0 * a - 0.30 * p + 0.4;
  float l3 = 5.0 * a + 0.80 * p + 2.0;
  float l4 = 9.0 * a - 1.30 * p;
  return vec2(
    0.10 * sin(l1) + 0.12 * sin(l2) + 0.05 * sin(l3) + 0.025 * sin(l4),
    0.20 * cos(l1) + 0.36 * cos(l2) + 0.25 * cos(l3) + 0.225 * cos(l4)
  );
}
// How gnarled wood of this age is: smooth shoots, contorted old wood.
float gnarl(float age) { return 0.25 + 1.75 * smoothstep(0.12, 0.85, age); }
// Total surface offset (and its angle derivative) for this vertex.
vec2 surfaceOffset(float age) {
  vec2 f = flutes(aAngle, aPath) * gnarl(age);
  return f + aBurl * smoothstep(0.15, 0.7, age);
}
`;

// normal attribute = outward direction on the round tube; tilt it by the
// slope of the flutes so ridges and grooves catch the light.
const NORMAL_VERTEX = /* glsl */ `
vec2 nOff = surfaceOffset(uNow - aDepth);
vec3 objectNormal = normalize(normal - (nOff.y / (1.0 + nOff.x)) * cross(aTangent, normal));
#ifdef USE_TANGENT
  vec3 objectTangent = vec3(tangent.xyz);
#endif
`;

// position = centreline point.
const GROW_VERTEX = /* glsl */ `
float age = uNow - aDepth;
float grown = step(0.0, age);
float thick = uMinThick + (1.0 - uMinThick) * pow(smoothstep(0.0, uSpan, age), uThickPow);
float tip = smoothstep(0.0, uTipLen, age);
vec2 off = surfaceOffset(age);
vec3 transformed = position + normal * (aRadius * thick * tip * grown * (1.0 + off.x));
transformed += windSway(position, age);
vAge = age;
vHeight = position.y;
vGroove = clamp(-off.x * 2.5, 0.0, 1.0);
vLine = aLine;
vPath = aPath;
// Bark lives on the full-grown cylinder, so its pattern stays put (and
// cracks open) as the wood thickens. Plates are longer than wide.
vBarkP = vec3(cos(aAngle) * aBarkR * 7.0, sin(aAngle) * aBarkR * 7.0, aPath * 1.3);
// Cheap ambient occlusion: wood deep in the crown and at the ground sees less sky.
float crownDist = length(position - uCrown.xyz) / max(uCrown.w, 0.5);
vWoodAO = mix(0.55, 1.0, smoothstep(0.15, 0.9, crownDist)) * mix(0.6, 1.0, smoothstep(-0.2, 0.7, position.y));
`;

// The followed lineage: a faint golden vein with pulses flowing toward the leaf.
const VEIN_FRAGMENT = /* glsl */ `
#include <emissivemap_fragment>
float pulse = pow(1.0 - fract(vPath * 0.3 - uTime * 0.55), 10.0);
totalEmissiveRadiance += vec3(1.0, 0.72, 0.25) * uVein * vLine * (0.05 + 0.55 * pulse);
`;

const FRAGMENT_HEADER = /* glsl */ `
uniform float uTwig0;
uniform float uTwig1;
uniform float uBark0;
uniform float uBark1;
uniform vec3 uShoot;
uniform vec3 uTwigColor;
uniform vec3 uWeathered;
uniform vec3 uMoss;
varying float vAge;
varying float vHeight;
varying float vGroove;
varying vec3 vBarkP;
varying float vWoodAO;
uniform vec3 uBarkDark;
uniform vec3 uBarkPlate;
uniform vec3 uLichen;
uniform float uSnow;
uniform float uTime;
uniform float uVein;
varying float vLine;
varying float vPath;
uniform vec3 uUpView;
float barkH;

vec3 hash33(vec3 p) {
  p = fract(p * vec3(0.1031, 0.1030, 0.0973));
  p += dot(p, p.yxz + 33.33);
  return fract((p.xxy + p.yxx) * p.zyx);
}
// Cellular noise: distance to the nearest and second-nearest feature point.
vec2 voronoi(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  float d1 = 8.0;
  float d2 = 8.0;
  for (int z = -1; z <= 1; z++)
  for (int y = -1; y <= 1; y++)
  for (int x = -1; x <= 1; x++) {
    vec3 g = vec3(float(x), float(y), float(z));
    vec3 r = g + hash33(i + g) - f;
    float d = dot(r, r);
    if (d < d1) { d2 = d1; d1 = d; } else if (d < d2) { d2 = d; }
  }
  return sqrt(vec2(d1, d2));
}
float vnoise(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash33(i).x, b = hash33(i + vec3(1, 0, 0)).x, c = hash33(i + vec3(0, 1, 0)).x, d = hash33(i + vec3(1, 1, 0)).x;
  float e = hash33(i + vec3(0, 0, 1)).x, g = hash33(i + vec3(1, 0, 1)).x, h = hash33(i + vec3(0, 1, 1)).x, k = hash33(i + vec3(1, 1, 1)).x;
  return mix(mix(mix(a, b, f.x), mix(c, d, f.x), f.y), mix(mix(e, g, f.x), mix(h, k, f.x), f.y), f.z);
}
// Bark relief: none on green shoots, deep fissures on old wood.
float barkDepth(float age) {
  return smoothstep(uBark0, uBark1, age) * (1.0 + 1.2 * smoothstep(0.3, 0.9, age));
}
`;

// Green shoot -> brown twig -> procedural bark -> ancient grey, fissured,
// lichen-spotted, mossy bark.
const COLOR_FRAGMENT = /* glsl */ `
float barkMix = smoothstep(uBark0, uBark1, vAge);
float old = smoothstep(0.3, 0.95, vAge);
vec3 young = mix(uShoot, uTwigColor, smoothstep(uTwig0, uTwig1, vAge));
// Plates and fissures; fissures widen as the wood ages.
// Warp the cells so fissures wander like real bark rather than tiles.
vec3 warp = vec3(vnoise(vBarkP * 0.45), vnoise(vBarkP * 0.45 + 7.3), vnoise(vBarkP * 0.45 + 13.1)) - 0.5;
vec2 cell = voronoi(vBarkP + warp * 1.6);
float edge = cell.y - cell.x;
float fissure = 1.0 - smoothstep(0.0, mix(0.05, 0.28, old), edge);
float grain = vnoise(vBarkP * vec3(1.0, 1.0, 0.25) * 3.0);
float fine = vnoise(vBarkP * 9.0);
barkH = (1.0 - fissure) * (0.75 + 0.25 * grain) + 0.08 * fine;
vec3 bark = mix(uBarkDark, uBarkPlate * (0.75 + 0.5 * grain), 1.0 - fissure);
bark *= 0.85 + 0.3 * fine;
// Old plates weather to silver-grey; lichen spots them.
bark = mix(bark, uWeathered * (0.8 + 0.4 * grain), 0.5 * old * (1.0 - fissure));
float lichen = smoothstep(0.62, 0.72, vnoise(vBarkP * 0.7 + 3.1)) * old * (1.0 - fissure);
bark = mix(bark, uLichen * (0.8 + 0.3 * fine), lichen * 0.75);
// Moss settles in the fissures low on old wood.
float moss = (1.0 - smoothstep(0.1, 1.8, vHeight)) * smoothstep(0.25, 0.6, vAge) * fissure;
bark = mix(bark, uMoss * (0.8 + 0.4 * grain), moss * 0.85);
// Shade the grooves between the twisted ridges.
bark *= 1.0 - 0.55 * vGroove * old;
diffuseColor.rgb *= mix(young, bark, barkMix) * vWoodAO;
// Snow settles on the tops of branches in the ice ages.
float snowTop = smoothstep(0.35, 0.8, dot(normalize(vNormal), uUpView)) * uSnow * smoothstep(0.02, 0.1, vAge);
diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.93, 0.95, 0.98), snowTop);
if (!gl_FrontFacing) diffuseColor.rgb *= 0.3; // inside of the wood
barkH *= barkMix;
`;

// Bend the normal by the bark's slope in screen space (bump mapping without a map).
const BARK_NORMAL_FRAGMENT = /* glsl */ `
{
  vec3 dpdx = dFdx(-vViewPosition);
  vec3 dpdy = dFdy(-vViewPosition);
  vec3 r1 = cross(dpdy, normal);
  vec3 r2 = cross(normal, dpdx);
  float det = dot(dpdx, r1);
  float strength = 0.04 * barkDepth(vAge);
  vec3 grad = sign(det) * (dFdx(barkH) * r1 + dFdy(barkH) * r2) * strength;
  normal = normalize(abs(det) * normal - grad);
}
`;

// Fresh shoots are smoother and catch a little sheen.
const ROUGHNESS_FRAGMENT = /* glsl */ `
float roughnessFactor = mix(0.5, roughness, smoothstep(0.0, uBark1, vAge));
`;

// Every branch ends in a rounded cap (a few shrinking rings past its last
// point), so a fork that turns sharply never shows the hollow inside.
const CAP_ALONG = [0.3, 0.6, 0.85];
const CAP_RADIUS = [0.95, 0.78, 0.42];

function buildGeometry(branches) {
  let vertexCount = 0;
  let indexCount = 0;
  for (const br of branches) {
    br.radial = radialSegments(Math.max(...br.radii));
    const rings = br.points.length + CAP_ALONG.length;
    vertexCount += rings * (br.radial + 1);
    indexCount += (rings - 1) * br.radial * 6;
  }
  const position = new Float32Array(vertexCount * 3);
  const normal = new Float32Array(vertexCount * 3);
  const tangent = new Float32Array(vertexCount * 3);
  const uv = new Float32Array(vertexCount * 2);
  const aDepth = new Float32Array(vertexCount);
  const aRadius = new Float32Array(vertexCount);
  const aAngle = new Float32Array(vertexCount);
  const aPath = new Float32Array(vertexCount);
  const aBarkR = new Float32Array(vertexCount);
  const aBurl = new Float32Array(vertexCount * 2);
  const aLine = new Float32Array(vertexCount);
  const index = new Uint32Array(indexCount);
  const UP = new THREE.Vector3(0, 1, 0);
  const radial = new THREE.Vector3();

  let v = 0;
  let k = 0;
  for (const br of branches) {
    const base = v;
    br.vStart = base;
    const m = br.radial;
    const maxR = Math.max(...br.radii);
    const uRepeat = Math.max(1, Math.round(maxR * 5));
    const burls = makeBurls(br, maxR);
    const last = br.points.length - 1;
    const rings = br.points.length + CAP_ALONG.length;
    const capP = new THREE.Vector3();
    for (let r = 0; r < rings; r++) {
      const cap = r - last; // 1.. for the cap rings
      const i = Math.min(r, last);
      const n = br.normals[i];
      const b = br.binormals[i];
      const t = br.tangents[i];
      const along = cap > 0 ? br.radii[last] * CAP_ALONG[cap - 1] : 0;
      const p = cap > 0 ? capP.copy(br.points[last]).addScaledVector(t, along) : br.points[i];
      const shrink = cap > 0 ? CAP_RADIUS[cap - 1] : 1;
      const dist = br.dists[i] + along;
      const path = br.paths[i] + along;
      for (let j = 0; j <= m; j++) {
        const a = (j / m) * Math.PI * 2;
        const c = Math.cos(a);
        const s = Math.sin(a);
        radial.set(c * n.x + s * b.x, c * n.y + s * b.y, c * n.z + s * b.z);
        // Buttress roots are fins: taller than they are wide near the trunk.
        const fin = br.fin ? 1 + br.fin * Math.abs(radial.dot(UP)) * Math.exp(-dist * 0.9) : 1;
        let burl = 0;
        let burlDa = 0;
        for (const q of burls) {
          let da = a - q.a;
          da -= Math.round(da / (Math.PI * 2)) * Math.PI * 2;
          const dd = dist - q.d;
          const val = q.amp * Math.exp(-(dd * dd) / (q.w * q.w) - (da * da) / (q.aw * q.aw));
          burl += val;
          burlDa += val * ((-2 * da) / (q.aw * q.aw));
        }
        position.set([p.x, p.y, p.z], v * 3);
        normal.set([radial.x, radial.y, radial.z], v * 3);
        tangent.set([t.x, t.y, t.z], v * 3);
        // Bark grain spirals around old wood.
        uv[v * 2] = (j / m) * uRepeat + path * 0.12;
        uv[v * 2 + 1] = path / 1.6;
        aDepth[v] = br.depths[i];
        aRadius[v] = br.radii[i] * fin * shrink;
        aAngle[v] = a;
        aPath[v] = path;
        aBarkR[v] = br.barkRadii[i];
        aBurl[v * 2] = burl;
        aBurl[v * 2 + 1] = burlDa;
        v++;
      }
    }
    br.vCount = v - base;
    for (let i = 0; i < rings - 1; i++) {
      for (let j = 0; j < m; j++) {
        const a = base + i * (m + 1) + j;
        const b = a + m + 1;
        index[k++] = a;
        index[k++] = a + 1;
        index[k++] = b;
        index[k++] = b;
        index[k++] = a + 1;
        index[k++] = b + 1;
      }
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(position, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(normal, 3));
  geometry.setAttribute('aTangent', new THREE.BufferAttribute(tangent, 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geometry.setAttribute('aDepth', new THREE.BufferAttribute(aDepth, 1));
  geometry.setAttribute('aRadius', new THREE.BufferAttribute(aRadius, 1));
  geometry.setAttribute('aAngle', new THREE.BufferAttribute(aAngle, 1));
  geometry.setAttribute('aPath', new THREE.BufferAttribute(aPath, 1));
  geometry.setAttribute('aBarkR', new THREE.BufferAttribute(aBarkR, 1));
  geometry.setAttribute('aBurl', new THREE.BufferAttribute(aBurl, 2));
  geometry.setAttribute('aLine', new THREE.BufferAttribute(aLine, 1).setUsage(THREE.DynamicDrawUsage));
  geometry.setIndex(new THREE.BufferAttribute(index, 1));
  return geometry;
}

/** Seeded burls (rounded swellings) on thicker branches. */
function makeBurls(br, maxR) {
  if (maxR < 0.12 || br.length < 1) return [];
  const rand = createRandom(`${br.node.id}-burls`);
  const count = 1 + Math.floor(rand() * Math.min(4, br.length / 1.2));
  return Array.from({ length: count }, () => ({
    d: rand.range(0.15, 0.9) * br.length,
    a: rand.range(0, Math.PI * 2),
    w: rand.range(0.2, 0.55),
    aw: rand.range(0.45, 0.9),
    amp: rand.range(0.2, 0.45),
  }));
}

function radialSegments(radius) {
  return Math.max(5, Math.min(20, Math.round(4 + radius * 26)));
}
