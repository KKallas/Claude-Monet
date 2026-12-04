// Polycarbonate, clear: seen through, glossy.
void surface(inout Surface s) {
  s.color = base(hex(0xdceaf7));
  s.opacity = 0.35;
  s.roughness = 0.05;
  s.clearcoat = 1.0;
  s.clearcoatRoughness = 0.05;
}
