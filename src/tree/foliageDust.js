// The immensity of a big clade: soft, round, fractal foliage.
//
// Each living clade richer than ten species carries clumps of foliage on
// short sprigs off the last part of its twig; each clump is made of smaller
// sub-clumps, and each sub-clump of many small leaves sitting on its surface
// (twig -> sprig -> clump -> sub-clump -> leaf, a little fractal). Every leaf
// takes its normal from the clump it belongs to, so a clump is lit as one
// round, soft volume (bright where it faces the sun, shaded inside), and
// leaves point outward, calm rather than spiky. Richer clades get more and
// bigger clumps (the leafy sleeve grows with the sixth root of species).
//
// Twig, sprig, clump and leaf are placed from the same branch frame on the
// GPU (branchTexture.js) and sway with the same wind, so nothing floats.
// Leaves are GPU points drawn as little leaf shapes, coloured by conservation
// status sampled from the clade's approximate share of threatened species.
// Detail follows the zoom leaf by leaf: near the camera every leaf draws, far
// away a shuffled share draws, a little larger. Further out, each clump is
// also drawn as one soft round stand-in covered in screen-sized micro leaves
// (one every few pixels, in the clump's mix of greens and autumn colours),
// cross-faded in as the single leaves thin out, so a distant crown reads as
// countless leaves at the cost of one sprite per clump.
import * as THREE from 'three';
import { createRandom } from '../random.js';
import { windUniforms, WIND_GLSL } from '../wind.js';
import { leafLight } from './leaves.js';
import { STATUS, threatOf, sampleStatus } from './status.js';

const TUFT_MAX = 10;
const glsl = (hex) => {
  const c = new THREE.Color(hex);
  return `vec3(${c.r.toFixed(4)}, ${c.g.toFixed(4)}, ${c.b.toFixed(4)})`;
};

// Shared: the twig's frame at a point "along" its last part (0 = tip).
const FRAME_GLSL = /* glsl */ `
uniform float uNow;
uniform highp sampler2D uBranchTex;
vec4 sampleTexel(float s, float k) {
  int t = int(s) * 3 + int(k);
  int w = textureSize(uBranchTex, 0).x;
  return texelFetch(uBranchTex, ivec2(t % w, t / w), 0);
}
// Fills P, T, N, B for the twig described by br at "along"; returns the age there.
float twigFrame(vec4 br, float along, float open, out vec3 P, out vec3 T, out vec3 N, out vec3 B) {
  float d0 = br.z;
  float d1 = br.w;
  float depth = max(d0, min(uNow, d1) - along * (d1 - d0) * 0.85 * open);
  float f = clamp((depth - d0) / max(d1 - d0, 1e-6), 0.0, 1.0) * (br.y - 1.0);
  float si = min(floor(f), br.y - 2.0);
  P = mix(sampleTexel(br.x + si, 0.0).xyz, sampleTexel(br.x + si + 1.0, 0.0).xyz, f - si);
  T = normalize(sampleTexel(br.x + si, 1.0).xyz);
  N = normalize(sampleTexel(br.x + si, 2.0).xyz);
  B = cross(T, N);
  return uNow - depth;
}
`;

const v3 = {
  add: (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]],
  sub: (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
  mul: (a, s) => [a[0] * s, a[1] * s, a[2] * s],
  len: (a) => Math.hypot(a[0], a[1], a[2]),
  norm: (a) => {
    const l = Math.hypot(a[0], a[1], a[2]) || 1;
    return [a[0] / l, a[1] / l, a[2] / l];
  },
};
const randomDir = (rand) => {
  let x, y, z, d;
  do {
    x = rand.range(-1, 1);
    y = rand.range(-1, 1);
    z = rand.range(-1, 1);
    d = x * x + y * y + z * z;
  } while (d > 1 || d < 1e-3);
  return v3.norm([x, y, z]);
};

export function createFoliageDust(branches, branchTex, { budget = 200000 } = {}) {
  const masses = branches.filter(
    (br) => !br.isRoot && !br.node.children.length && !br.node.endMa && !br.node.leaves && (br.node.species ?? 1) > TUFT_MAX,
  );
  const weights = masses.map((br) => Math.sqrt(br.node.species));
  const total = weights.reduce((a, b) => a + b, 0) || 1;

  const sprigs = [];
  const leaves = [];
  const clumpList = [];
  masses.forEach((br, m) => {
    const rand = createRandom(`${br.node.id}-clumps`);
    const species = br.node.species;
    const ls = br.leafScale ?? 1;
    const R = 0.42 * Math.pow(species, 1 / 6) * ls; // the leafy sleeve
    const nClumps = Math.round(THREE.MathUtils.clamp(4 + 5 * Math.log10(species / TUFT_MAX), 4, 28));
    const nLeaves = Math.max(60, Math.round((budget * weights[m]) / total));
    const threat = threatOf(br.node);
    // Local frame offsets are [along tangent, along normal, along binormal].
    const clumps = [];
    for (let k = 0; k < nClumps; k++) {
      const along = k === 0 ? 0 : Math.pow(rand(), 1.1) * 0.85; // one clump crowns the tip
      const ang = rand.range(0, Math.PI * 2);
      const elev = k === 0 ? 1.3 : rand.range(0.35, 1.0);
      const reach = (k === 0 ? 0.35 : rand.range(0.45, 0.85)) * R * (1 - 0.35 * along);
      const dir = [Math.sin(elev), Math.cos(elev) * Math.cos(ang), Math.cos(elev) * Math.sin(ang)];
      const centre = v3.mul(dir, reach);
      const radius = R * rand.range(0.38, 0.58) * (1 - 0.3 * along);
      const subs = [];
      for (let j = 0; j < 4; j++) {
        const d = randomDir(rand);
        subs.push({ centre: v3.add(centre, v3.mul(d, radius * 0.5)), radius: radius * rand.range(0.5, 0.65) });
      }
      const clump = { along, centre, radius, subs };
      clumps.push(clump);
      clumpList.push({ br, along, centre, radius, threat: threat ?? -1, seed: rand() });
      sprigs.push({ br, along, tip: centre, radius: 0.014 * Math.max(0.5, ls) * (0.7 + reach / Math.max(R, 1e-3)) });
    }
    for (let k = 0; k < nLeaves; k++) {
      const c = clumps[Math.floor(rand() * clumps.length)];
      const sc = c.subs[Math.floor(rand() * c.subs.length)];
      const d = randomDir(rand);
      const pos = v3.add(sc.centre, v3.mul(d, sc.radius * rand.range(0.8, 1.0)));
      // Normal: mostly out of the whole clump, a little out of the sub-clump.
      const normal = v3.norm(v3.add(v3.mul(v3.norm(v3.sub(pos, c.centre)), 0.65), v3.mul(d, 0.35)));
      leaves.push({
        br,
        along: c.along,
        off: pos,
        normal,
        size: rand.range(0.032, 0.052) * Math.max(0.6, ls),
        status: sampleStatus(threat, rand, 0.04),
        shade: rand.range(0.82, 1.12),
        rank: rand(),
      });
    }
  });

  const branchAttr = (list) => {
    const a = new Float32Array(list.length * 4);
    list.forEach((p, i) => a.set([branchTex.start.get(p.br), p.br.points.length, p.br.depths[0], p.br.depths.at(-1)], i * 4));
    return a;
  };

  // --- Leaves: points.
  const n = leaves.length;
  const aLocal = new Float32Array(n * 4);
  const aNormal = new Float32Array(n * 3);
  const aMisc = new Float32Array(n * 4);
  leaves.forEach((p, i) => {
    aLocal.set([p.along, ...p.off], i * 4);
    aNormal.set(p.normal, i * 3);
    aMisc.set([p.size, p.rank, p.status, p.shade], i * 4);
  });
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
  geometry.setAttribute('aBranch', new THREE.BufferAttribute(branchAttr(leaves), 4));
  geometry.setAttribute('aLocal', new THREE.BufferAttribute(aLocal, 4));
  geometry.setAttribute('aNormal', new THREE.BufferAttribute(aNormal, 3));
  geometry.setAttribute('aMisc', new THREE.BufferAttribute(aMisc, 4));

  const uniforms = THREE.UniformsUtils.merge([THREE.UniformsLib.fog]);
  Object.assign(uniforms, {
    uNow: { value: 0 },
    uBranchTex: { value: branchTex.texture },
    uPointScale: { value: 500 },
    uLodNear: { value: 8 },
    uSunDir: { value: new THREE.Vector3(0.7, 0.6, 0.3) },
    uSunColor: leafLight.uSunColor,
    ...windUniforms,
    uCrown: leafLight.uCrown,
  });
  const statusColors = STATUS.map((s, i) => `s < ${i + 1.5} ? ${glsl(s.color)} : `).join('') + 'vec3(0.0)';

  const material = new THREE.ShaderMaterial({
    uniforms,
    fog: true,
    vertexShader: /* glsl */ `
      attribute vec4 aBranch;
      attribute vec4 aLocal;
      attribute vec3 aNormal;
      attribute vec4 aMisc;
      uniform float uPointScale;
      uniform float uLodNear;
      uniform vec4 uCrown;
      uniform vec3 uSunDir;
      uniform vec3 uSunColor;
      varying vec3 vColor;
      varying float vAngle;
      ${WIND_GLSL}
      ${FRAME_GLSL}
      #include <fog_pars_vertex>
      void main() {
        float shown = step(aBranch.z, uNow);
        float open = smoothstep(0.0, 0.08, uNow - aBranch.z);
        vec3 P, T, N, B;
        float age = twigFrame(aBranch, aLocal.x, open, P, T, N, B);
        P += (T * aLocal.y + N * aLocal.z + B * aLocal.w) * open;
        P += windSway(P, age);
        vec3 nrm = normalize(T * aNormal.x + N * aNormal.y + B * aNormal.z);
        vec4 mvPosition = modelViewMatrix * vec4(P, 1.0);
        gl_Position = projectionMatrix * mvPosition;
        // Detail by distance: near the camera every leaf, far away a shuffled
        // share, each grown a little more than they thin out.
        float dist = max(-mvPosition.z, 0.05);
        float keep = clamp(pow(uLodNear / dist, 2.0), 0.2, 1.0);
        float size = aMisc.x * open * shown * step(aMisc.y, keep) * pow(keep, -0.7);
        gl_PointSize = size * uPointScale / dist;
        // Healthy leaves in varied greens; threatened ones in their status colour.
        float s = aMisc.z;
        vec3 green = mix(vec3(0.12, 0.38, 0.06), vec3(0.30, 0.60, 0.12), fract(aMisc.w * 7.31));
        vec3 base = (s > 0.5 ? ${statusColors} : green) * aMisc.w;
        // Each clump is lit as one soft, round volume.
        float sun = dot(nrm, normalize(uSunDir));
        float wrap = clamp((sun + 0.45) / 1.45, 0.0, 1.0);
        float inner = length(P - uCrown.xyz) / max(uCrown.w, 0.5);
        float ao = mix(0.7, 1.0, smoothstep(0.2, 0.95, inner));
        vColor = base * (0.38 + 0.85 * wrap * uSunColor) * ao;
        // Leaves point outward: turn each sprite along its normal on screen.
        vec3 vn = normalize((modelViewMatrix * vec4(nrm, 0.0)).xyz);
        vAngle = atan(vn.y, vn.x) - 1.5708;
        #include <fog_vertex>
      }`,
    fragmentShader: /* glsl */ `
      varying vec3 vColor;
      varying float vAngle;
      #include <fog_pars_fragment>
      void main() {
        // A small rounded leaf, pointing outward.
        vec2 c = gl_PointCoord - 0.5;
        c.y = -c.y;
        float ca = cos(vAngle), sa = sin(vAngle);
        c = vec2(ca * c.x + sa * c.y, -sa * c.x + ca * c.y);
        float along = c.y * 2.0; // -1..1, tip at +1
        float half_ = 0.36 * pow(max(1.0 - along * along, 0.0), 0.6) * (1.0 - 0.25 * along);
        if (abs(c.x) > half_ || abs(along) > 1.0) discard;
        vec3 col = vColor * (0.85 + 0.25 * (0.5 + c.y)) * (1.0 - 0.2 * smoothstep(0.6, 1.0, abs(c.x) / half_));
        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
        #include <fog_fragment>
      }`,
  });
  const points = new THREE.Points(geometry, material);
  points.frustumCulled = false;

  // --- Sprigs: short three-sided tubes from the twig into each clump.
  const tube = new THREE.BufferGeometry();
  {
    const pos = [];
    const idx = [];
    for (let r = 0; r < 2; r++) for (let j = 0; j < 3; j++) pos.push(Math.cos((j / 3) * Math.PI * 2), r, Math.sin((j / 3) * Math.PI * 2));
    for (let j = 0; j < 3; j++) {
      const a = j;
      const b = (j + 1) % 3;
      idx.push(a, b, a + 3, b, b + 3, a + 3);
    }
    tube.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    tube.setAttribute('normal', new THREE.Float32BufferAttribute(pos.map((v, i) => (i % 3 === 1 ? 0 : v)), 3));
    tube.setIndex(idx);
  }
  const sg = new THREE.InstancedBufferGeometry();
  sg.index = tube.index;
  sg.setAttribute('position', tube.attributes.position);
  sg.setAttribute('normal', tube.attributes.normal);
  const sLocal = new Float32Array(sprigs.length * 4);
  const sRadius = new Float32Array(sprigs.length);
  sprigs.forEach((s, i) => {
    sLocal.set([s.along, ...s.tip], i * 4);
    sRadius[i] = s.radius;
  });
  sg.setAttribute('aBranch', new THREE.InstancedBufferAttribute(branchAttr(sprigs), 4));
  sg.setAttribute('aLocal', new THREE.InstancedBufferAttribute(sLocal, 4));
  sg.setAttribute('aRadius', new THREE.InstancedBufferAttribute(sRadius, 1));
  sg.instanceCount = sprigs.length;
  const sprigMat = new THREE.MeshStandardMaterial({ color: '#5a4630', roughness: 0.9, metalness: 0 });
  sprigMat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader =
      `attribute vec4 aBranch;\nattribute vec4 aLocal;\nattribute float aRadius;\n${WIND_GLSL}\n${FRAME_GLSL}\n` +
      shader.vertexShader
        .replace(
          '#include <beginnormal_vertex>',
          /* glsl */ `
          float open = smoothstep(0.0, 0.08, uNow - aBranch.z) * step(aBranch.z, uNow);
          vec3 P, T, N, B;
          float sAge = twigFrame(aBranch, aLocal.x, open, P, T, N, B);
          vec3 tipOff = (T * aLocal.y + N * aLocal.z + B * aLocal.w) * open;
          vec3 axis = normalize(tipOff + T * 1e-4);
          vec3 side = normalize(cross(axis, abs(axis.y) < 0.9 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0)));
          vec3 side2 = cross(axis, side);
          vec3 objectNormal = side * normal.x + side2 * normal.z;`,
        )
        .replace(
          '#include <begin_vertex>',
          /* glsl */ `
          vec3 transformed = P + tipOff * position.y + (side * position.x + side2 * position.z) * aRadius * open * (1.0 - 0.6 * position.y);
          transformed += windSway(transformed, sAge);`,
        );
  };
  const sprigMesh = new THREE.Mesh(sg, sprigMat);
  sprigMesh.frustumCulled = false;
  sprigMesh.receiveShadow = true;

  // --- Far stand-ins: one soft sprite of micro leaves per clump.
  const nc = clumpList.length;
  const cLocal = new Float32Array(nc * 4);
  const cMisc = new Float32Array(nc * 4);
  clumpList.forEach((c, i) => {
    cLocal.set([c.along, ...c.centre], i * 4);
    cMisc.set([c.radius, c.threat, c.seed, 0], i * 4);
  });
  const cg = new THREE.BufferGeometry();
  cg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(nc * 3), 3));
  cg.setAttribute('aBranch', new THREE.BufferAttribute(branchAttr(clumpList), 4));
  cg.setAttribute('aLocal', new THREE.BufferAttribute(cLocal, 4));
  cg.setAttribute('aMisc', new THREE.BufferAttribute(cMisc, 4));
  const farUniforms = { ...uniforms, uSunView: leafLight.uSunView, uPixelRatio: { value: 1 } };
  const farMaterial = new THREE.ShaderMaterial({
    uniforms: farUniforms,
    fog: true,
    vertexShader: /* glsl */ `
      attribute vec4 aBranch;
      attribute vec4 aLocal;
      attribute vec4 aMisc;
      uniform float uPointScale;
      uniform float uLodNear;
      varying float vFade;
      varying float vThreat;
      varying float vSeed;
      ${WIND_GLSL}
      ${FRAME_GLSL}
      #include <fog_pars_vertex>
      void main() {
        float open = smoothstep(0.0, 0.08, uNow - aBranch.z) * step(aBranch.z, uNow);
        vec3 P, T, N, B;
        float age = twigFrame(aBranch, aLocal.x, open, P, T, N, B);
        P += (T * aLocal.y + N * aLocal.z + B * aLocal.w) * open;
        P += windSway(P, age);
        vec4 mvPosition = modelViewMatrix * vec4(P, 1.0);
        gl_Position = projectionMatrix * mvPosition;
        float dist = max(-mvPosition.z, 0.05);
        // Fades in where the single leaves have thinned out.
        vFade = smoothstep(uLodNear * 1.1, uLodNear * 2.6, dist) * open;
        gl_PointSize = aMisc.x * 2.5 * open * uPointScale / dist * step(0.001, vFade);
        vThreat = aMisc.y;
        vSeed = aMisc.z;
        #include <fog_vertex>
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uSunView;
      uniform vec3 uSunColor;
      varying float vFade;
      varying float vThreat;
      varying float vSeed;
      #include <fog_pars_fragment>
      float h21(vec2 p) {
        p = fract(p * vec2(123.34, 456.21));
        p += dot(p, p + 45.32);
        return fract(p.x * p.y);
      }
      void main() {
        vec2 c = gl_PointCoord - 0.5;
        c.y = -c.y;
        float r = length(c) * 2.0;
        // A ragged, leafy edge.
        float ang = atan(c.y, c.x);
        float edge = 0.86 + 0.08 * sin(ang * 7.0 + vSeed * 40.0) + 0.06 * sin(ang * 13.0 + vSeed * 17.0);
        if (r > edge) discard;
        // Dithered cross-fade with the single leaves.
        if (h21(gl_FragCoord.xy + vSeed) > vFade) discard;
        // Micro leaves: one per small screen cell, each its own colour.
        vec2 cell = floor(gl_FragCoord.xy / 2.6);
        float k = h21(cell + vSeed * 91.0);
        float k2 = h21(cell * 1.7 + 3.1);
        vec3 green = mix(vec3(0.12, 0.38, 0.06), vec3(0.32, 0.62, 0.12), k);
        vec3 col = green;
        if (vThreat > 0.0 && k2 < vThreat) {
          col = k2 < vThreat * 0.22 ? vec3(0.78, 0.19, 0.11) : k2 < vThreat * 0.6 ? vec3(0.88, 0.47, 0.13) : vec3(0.89, 0.71, 0.16);
        } else if (k2 > 0.965) {
          col = vec3(0.48, 0.35, 0.22); // a dry leaf
        }
        // Lit as a round volume; small gaps show the shade inside.
        vec3 n = vec3(c * 2.0, sqrt(max(0.0, 1.0 - r * r)));
        float wrap = clamp((dot(n, normalize(uSunView)) + 0.45) / 1.45, 0.0, 1.0);
        float gap = smoothstep(0.08, 0.2, h21(cell + 7.7));
        col *= (0.38 + 0.85 * wrap * uSunColor) * mix(0.45, 1.0, gap) * (0.85 + 0.3 * k2);
        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
        #include <fog_fragment>
      }`,
  });
  const farPoints = new THREE.Points(cg, farMaterial);
  farPoints.frustumCulled = false;

  const mesh = new THREE.Group();
  mesh.add(sprigMesh, points, farPoints);

  return {
    mesh,
    count: n,
    /** For picking: each mass's twig, sleeve size and clump centres. */
    masses: masses.map((br) => ({ br, R: 0.42 * Math.pow(br.node.species, 1 / 6) * (br.leafScale ?? 1) })),
    update(now, renderer, camera, sunDir) {
      uniforms.uNow.value = now;
      if (sunDir) uniforms.uSunDir.value.copy(sunDir);
      const h = renderer.domElement.height;
      uniforms.uPointScale.value = h * 0.5 * camera.projectionMatrix.elements[5];
    },
    /** Distance (world units) within which every leaf is drawn. */
    setDetail(nearDistance) {
      uniforms.uLodNear.value = nearDistance;
    },
  };
}
