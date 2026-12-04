// PETG, printed: a bead every 0.2 mm layer on the walls, 0.4 mm lines on tops and bottoms. Zoom in to see them.
void surface(inout Surface s) {
  s.color = base(hex(0xc9ced8));
  s.roughness = 0.32;
  printed(s, 0.2, 0.4);
}
