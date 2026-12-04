// The look: how the part is drawn. Three styles (rendered, shaded, hidden line); in the rendered one each part is
// drawn by its material's shader (surface.js): Monet's own materials and the project's, listed in the Materials room.
//
// The rendered style is Adam Designer's world brought over: its room environment (RoomEnvironment through PMREM,
// sigma 0.04), AgX tone mapping at exposure 1, one white sun of strength 2 at azimuth 55 / elevation 47, and its
// physical materials (its "Brushed aluminium" and "White PVC" values, now in profiles/materials/*/shader.glsl). There
// it runs on WebGPU with node materials and a post chain; here the same recipe is set on plain three.js materials, so
// there are no screen-space reflections. Monet is Z up where Adam is Y up: the environment and the sun are turned to match.
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { surfaceMaterial, traits } from './surface.js';

export const STYLES = { rendered: 'Rendered', shaded: 'Shaded', hidden: 'Hidden line' };
const PAPER = '#161b27';          // hidden line: the faces take the colour of the page, only lines remain
const CLEAR = 0.35;               // a clear material where its shader is not drawn (shaded): seen through this much
// a material whose shader is not here (or does not compile): grey, as printed PLA was
export const PLAIN = 'void surface(inout Surface s) {\n  s.color = base(hex(0xc9ced8));\n  s.roughness = 0.5;\n}\n';

/**
 * The look of one view. `lights` are the plain lights of the shaded style: {hemi, head}.
 * Returns {style, set(style), material(spec), edge(), base()}: spec is {material, color}.
 */
export function createLook(renderer, scene, lights) {
  const room = new THREE.PMREMGenerator(renderer);
  const environment = room.fromScene(new RoomEnvironment(), 0.04).texture;
  room.dispose();
  const sun = new THREE.DirectionalLight(0xffffff, 2);
  const az = 55 * Math.PI / 180, el = 47 * Math.PI / 180;
  sun.position.set(Math.sin(az) * Math.cos(el), -Math.cos(az) * Math.cos(el), Math.sin(el)).multiplyScalar(20000);
  scene.add(sun);
  let style = 'rendered';

  const look = {
    get style() { return style; },
    set(next) {
      style = STYLES[next] ? next : 'rendered';
      const rendered = style === 'rendered';
      scene.environment = rendered ? environment : null;
      scene.environmentIntensity = 1;
      scene.environmentRotation.set(Math.PI / 2, 0, 0);      // the room's ceiling to +Z
      sun.visible = rendered;
      lights.hemi.visible = lights.head.visible = style === 'shaded';
      renderer.toneMapping = rendered ? THREE.AgXToneMapping : THREE.NoToneMapping;
      renderer.toneMappingExposure = 1;
      scene.traverse((o) => { if (o.material) o.material.needsUpdate = true; });      // tone mapping is compiled in
    },
    /** The material of a part's faces. spec: {shader: its material's GLSL, color: the one chosen in the canvas or none}.
     *  Vertex colours stay on in every style: they carry what is selected. */
    material(spec = {}) {
      const common = { vertexColors: true, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 };
      if (style === 'hidden') return new THREE.MeshBasicMaterial({ ...common, toneMapped: false });
      const shader = spec.shader || PLAIN;
      if (style === 'shaded') {
        const m = new THREE.MeshStandardMaterial({ ...common, metalness: 0, roughness: 0.8 });
        // clear: seen through in every style but hidden line; its opacity is its own (styleAll keeps it, x-ray or not)
        return traits(shader).clear ? Object.assign(m, { transparent: true, opacity: CLEAR, depthWrite: false, userData: { opacity: CLEAR } }) : m;
      }
      return surfaceMaterial(shader, { color: spec.color || null, common });
    },
    /** The room's own light, 0…1 of what it is (the lights of a Note shine in a dimmed room): environment, sun, lamps. */
    dim(f = 1) {
      scene.environmentIntensity = f;
      sun.intensity = 2 * f;
      lights.hemi.intensity = 1.1 * f;
      lights.head.intensity = 1.6 * f;
    },
    /** The colour and strength of the part's edges in this style. */
    edge() {
      return style === 'hidden' ? { color: 0xdfe4f0, opacity: 1 } : style === 'rendered' ? { color: 0x0b0d13, opacity: 0.5 } : { color: 0x10131b, opacity: 1 };
    },
    /** What an unselected face is painted: nothing over a material, the page under hidden lines, grey when shaded. */
    base() {
      return new THREE.Color(style === 'rendered' ? '#ffffff' : style === 'hidden' ? PAPER : '#b9c2d6');
    },
  };
  look.set(style);
  return look;
}
