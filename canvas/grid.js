// A grid as one sheet lying flat (z constant): lines every `steps` mm, three sizes of them, drawn by the sheet's own
// shader from where each point is in the world. Lines that would lie closer than the screen can show fade out, so
// the same sheet reads from a whole machine down to a pad; it fades towards its rim instead of ending in an edge.
// The ground under a part in the view (canvas.js) and the plane of a board in the PCB room (pcb.js).
import * as THREE from 'three';

/** The sheet: a square from -1 to 1, to be scaled and put where the grid lies. steps: [fine, middle, coarse] in mm. */
export function gridSheet(steps = [1, 10, 100], strength = 0.42) {
  const g = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
  g.setIndex([0, 1, 2, 0, 2, 3]);
  const sheet = new THREE.Mesh(g, new THREE.ShaderMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide,
    uniforms: { steps: { value: new THREE.Vector3(...steps) }, strength: { value: strength } },
    vertexShader: `varying vec2 at; varying vec2 within;
      void main() { vec4 w = modelMatrix * vec4(position, 1.0); at = w.xy; within = position.xy; gl_Position = projectionMatrix * viewMatrix * w; }`,
    fragmentShader: `varying vec2 at; varying vec2 within; uniform vec3 steps; uniform float strength;
      float lines(float every) {
        vec2 p = at / every, w = fwidth(p), g = abs(fract(p - 0.5) - 0.5) / w;
        return (1.0 - min(min(g.x, g.y), 1.0)) * (1.0 - smoothstep(0.06, 0.25, max(w.x, w.y)));
      }
      void main() {
        float a = max(max(lines(steps.x) * 0.3, lines(steps.y) * 0.55), lines(steps.z));
        a *= strength * smoothstep(0.0, 0.35, 1.0 - max(abs(within.x), abs(within.y)));
        if (a < 0.004) discard;
        gl_FragColor = vec4(0.66, 0.74, 0.9, a);
      }` }));
  sheet.renderOrder = 6;
  return sheet;
}
