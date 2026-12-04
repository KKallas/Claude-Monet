// A material's look: its shader.glsl, a surface function in GLSL, compiled into the part's material. Monet's own
// materials have one each (profiles/materials/<name>/shader.glsl), a project's own are materials/<name>/shader.glsl.
//
// The shader is GLSL, never JavaScript: it runs on the graphics card, where it can draw and nothing else (no page,
// no cookie, no request), so a material written by the agent never runs as the person in their page. It is put
// into three.js's own physical material (onBeforeCompile), so the room's light, the sun, tone mapping, the section,
// the selection's colours and the pixels of a light all go on working around it.
//
// What a shader writes:
//
//   void surface(inout Surface s) {
//     s.color = base(hex(0xc9ced8));      // the colour chosen for the part in the canvas, else this one
//     s.roughness = 0.5;
//     printed(s, 0.2, 0.4);               // 0.2 mm layers on the walls, 0.4 mm lines on tops and bottoms
//   }
import * as THREE from 'three';

export const PRELUDE = `// What Monet gives every material's shader, before it. Units: mm, in the part's own frame (Z up off the bed).
struct Surface {
  vec3 at;                   // where this point is
  vec3 normal;               // which way the face looks here
  vec3 color;                // its colour, linear (hex() and base() turn what a person writes into this)
  float opacity;             // 1 solid; written below 1, the material is drawn as clear
  float roughness;           // 0 mirror … 1 matt
  float metalness;           // 0 or 1, mostly
  float clearcoat;           // a lacquer over it, 0 … 1 (written at all, the material gets one)
  float clearcoatRoughness;
  vec3 emissive;             // light of its own, linear
  vec3 bend;                 // tilts the normal, in the part's frame: grain, bumps, printed layers
};
uniform vec3 monetPaint;     // the colour chosen for the part in the canvas (Look), linear
uniform float monetPainted;  // 1 when one was chosen

/** sRGB as written (0xc9ced8) to the linear colour a Surface holds. */
vec3 hex(int rgb) {
  vec3 c = vec3(float((rgb >> 16) & 255), float((rgb >> 8) & 255), float(rgb & 255)) / 255.0;
  return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c));
}
/** The colour chosen for the part in the canvas, else the material's own. */
vec3 base(vec3 own) { return monetPainted > 0.5 ? monetPaint : own; }

/** How much of a pattern of this period (mm) is seen at this distance: 1 near, fading to 0 finer than a pixel. */
float seen(float along, float period) { return 1.0 - smoothstep(0.3, 0.9, fwidth(along) / period); }

/** Smooth noise, 0 … 1, of a point (value noise on a unit lattice: scale the point for the size of its grain). */
float noise(vec3 p) {
  vec3 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  #define MONET_H(o) fract(sin(dot(i + o, vec3(127.1, 311.7, 74.7))) * 43758.5453)
  return mix(mix(mix(MONET_H(vec3(0, 0, 0)), MONET_H(vec3(1, 0, 0)), f.x), mix(MONET_H(vec3(0, 1, 0)), MONET_H(vec3(1, 1, 0)), f.x), f.y),
             mix(mix(MONET_H(vec3(0, 0, 1)), MONET_H(vec3(1, 0, 1)), f.x), mix(MONET_H(vec3(0, 1, 1)), MONET_H(vec3(1, 1, 1)), f.x), f.y), f.z);
  #undef MONET_H
}

/** A printed part, as a perfect nozzle would leave it: on the walls a rounded bead every layer (mm), on tops and
 *  bottoms lines (mm wide) side by side on the diagonal. Finer than a pixel it fades out, as it does to the eye. */
void printed(inout Surface s, float layer, float line) {
  float wall = 1.0 - abs(s.normal.z);                   // 1 on a wall, 0 on a top or a bottom
  float across = dot(s.at.xy, vec2(0.70710678));
  s.bend += vec3(0.0, 0.0, 1.0) * sin(6.2831853 * s.at.z / layer) * wall * seen(s.at.z, layer) * 0.6
          + vec3(0.70710678, 0.70710678, 0.0) * sin(6.2831853 * across / line) * (1.0 - wall) * seen(across, line) * 0.4;
}
`;

// what passes from the vertex to the fragment: the point and its normal in the part's frame, and that frame's axes
// as the view sees them (to bend the normal by)
const VARYINGS = 'varying vec3 monetAt;\nvarying vec3 monetNormal;\nvarying vec3 monetX;\nvarying vec3 monetY;\nvarying vec3 monetZ;';

/** A short, stable name of a text (FNV-1a): which compiled program is whose. */
export function hashOf(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(16).padStart(8, '0');
}

/** What the shader asks of the material around it, from what it writes (comments left out): clear, a lacquer. */
export function traits(code) {
  const bare = String(code ?? '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  return { clear: /\.\s*opacity\s*[-+*/]?=(?!=)/.test(bare), coat: /\.\s*clearcoat\s*[-+*/]?=(?!=)/.test(bare) };
}

/**
 * The part's material made of a shader: three.js's physical material with the surface function put in.
 * `common`: the options every part's material has (vertex colours, double sided, polygon offset); `color`: the
 * colour chosen in the canvas or none. A program that does not compile is told by watchErrors.
 */
export function surfaceMaterial(code, { color = null, common = {} } = {}) {
  const t = traits(code), key = hashOf(String(code));
  const m = new THREE.MeshPhysicalMaterial({ ...common, color: 0xffffff, metalness: 0, roughness: 0.5, clearcoat: t.coat ? 1 : 0 });
  const paint = { value: new THREE.Color(color || '#ffffff') }, painted = { value: color ? 1 : 0 };
  m.onBeforeCompile = (shader) => {
    shader.uniforms.monetPaint = paint;
    shader.uniforms.monetPainted = painted;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${VARYINGS}`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        monetAt = position; monetNormal = normal;
        monetX = normalMatrix * vec3(1.0, 0.0, 0.0); monetY = normalMatrix * vec3(0.0, 1.0, 0.0); monetZ = normalMatrix * vec3(0.0, 0.0, 1.0);`);
    // the material's own lines are numbered from 1 in what the compiler says (#line, source string 1)
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${VARYINGS}\n// monet-surface ${key}\n${PRELUDE}\n#line 1 1\n${code}\n#line 1 2\n`)
      .replace('#include <map_fragment>', `#include <map_fragment>
        Surface monetS = Surface(monetAt, normalize(monetNormal), base(vec3(0.6)), 1.0, 0.5, 0.0, 0.0, 0.0, vec3(0.0), vec3(0.0));
        surface(monetS);
        diffuseColor.rgb = max(monetS.color, vec3(0.0));
        diffuseColor.a *= clamp(monetS.opacity, 0.0, 1.0);
        totalEmissiveRadiance += max(monetS.emissive, vec3(0.0));`)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = clamp(monetS.roughness, 0.0, 1.0);')
      .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\nmetalnessFactor = clamp(monetS.metalness, 0.0, 1.0);')
      .replace('#include <normal_fragment_maps>', '#include <normal_fragment_maps>\nnormal = normalize(normal + mat3(monetX, monetY, monetZ) * monetS.bend);')
      .replace('#include <lights_physical_fragment>', `#include <lights_physical_fragment>
        #ifdef USE_CLEARCOAT
          material.clearcoat = clamp(monetS.clearcoat, 0.0, 1.0);
          material.clearcoatRoughness = clamp(monetS.clearcoatRoughness, 0.0525, 1.0);
        #endif`);
  };
  m.customProgramCacheKey = () => `monet-surface|${key}`;
  m.userData.surface = key;
  if (t.clear) m.userData.clear = true;      // its opacity is the shader's: blended, and not written to depth
  return m;
}

/**
 * Tell `onError(key, lines)` when a material's shader does not compile on this renderer: key is hashOf(its code),
 * lines are what the compiler said of the material's own lines ([{line, text}], line 0 when it did not say where).
 * Other programs' errors go on to three.js's own report.
 */
export function watchErrors(renderer, onError) {
  const before = renderer.debug.onShaderError;
  renderer.debug.onShaderError = (gl, program, vs, fs) => {
    const src = gl.getShaderSource(fs) ?? '', key = /\/\/ monet-surface ([0-9a-f]{8})/.exec(src)?.[1];
    if (!key) { if (before) before(gl, program, vs, fs); else console.error(gl.getProgramInfoLog(program), gl.getShaderInfoLog(vs), gl.getShaderInfoLog(fs)); return; }
    onError(key, errorLines(gl.getShaderInfoLog(fs) ?? '', gl.getShaderInfoLog(vs) ?? '', gl.getProgramInfoLog(program) ?? ''));
  };
}

/** The compiler's words, as lines of the material's own file where they say so (ERROR: 1:12: …). */
export function errorLines(...logs) {
  const out = [];
  for (const raw of logs.join('\n').split('\n')) {
    const l = raw.replace(/\0/g, '').trim();
    if (!l) continue;
    const m = /^(?:ERROR|WARNING):\s*(\d+):(\d+):\s*(.*)$/.exec(l);
    if (m && m[1] === '1') out.push({ line: Number(m[2]), text: m[3] });
    else if (m) out.push({ line: 0, text: `(Monet's part of it) ${m[3]}` });
    else if (!/^ERROR: \d+ compilation errors?|^(Fragment|Vertex) shader is not compiled/.test(l)) out.push({ line: 0, text: l });
  }
  return out;
}
