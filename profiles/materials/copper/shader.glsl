// Copper, and what it is plated with: one shader for every metal of a board. Bare it is copper; given a colour
// (the Look, or the PCB room: tin on pads and legs, gold) it is that plate, and how it shines follows the colour.
void surface(inout Surface s) {
  s.color = base(hex(0xd08a5c));
  s.metalness = 1.0;
  // a grey plate (tin) scatters the light more than a coloured one (copper, gold): from matt tin to bright gold
  float hi = max(s.color.r, max(s.color.g, s.color.b)), lo = min(s.color.r, min(s.color.g, s.color.b));
  float coloured = hi > 0.0 ? (hi - lo) / hi : 0.0;
  s.roughness = mix(0.4, 0.24, smoothstep(0.1, 0.6, coloured)) + 0.06 * (noise(s.at * 9.0) - 0.5);
}
