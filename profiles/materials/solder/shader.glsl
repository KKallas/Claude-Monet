// Solder, lead-free, as it sets: bright where it flowed smooth, a little frosted where it cooled last.
void surface(inout Surface s) {
  s.color = base(hex(0xcfd2d4));
  s.metalness = 1.0;
  float frost = noise(s.at * 6.0);
  s.roughness = 0.14 + 0.2 * frost * frost;
  s.bend = (vec3(noise(s.at * 14.0), noise(s.at * 14.0 + 31.7), noise(s.at * 14.0 + 67.3)) - 0.5) * 0.12;
}
