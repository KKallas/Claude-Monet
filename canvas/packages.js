// What stands on a footprint, worked out from the footprint alone: the part's body, its terminals (a chip's end caps,
// the bent legs of a SOT or a SOIC, the pins and wires that go through the board) and the solder that holds each to
// its pad. The PCB room draws this where the Note has drawn no body of its own; the solder it draws for every part.
//
// Everything is in the footprint's own frame, in mm: x and y as its pads are, z up from the copper the part sits on
// (so a pin through the board goes below 0). Nothing here knows of three.js: pcb.js makes the shapes.
//
// It is a guess by geometry, since a footprint only says where the pads are and how big the body is:
//   two pads under the ends of a low body          a chip: the body between two metal caps
//   a pad whose middle lies outside the body       a bent leg from the body's side down onto the pad
//   a pad half under the body                      a terminal on the body's wall, the solder climbing it
//   a drilled pad under the body                   a pin straight down through the hole
//   a drilled pad beside the body                  a wire out of the body's end, bent down into the hole

export const RING = 16;           // the points of a ring: four to a side, so a box and a circle loft into each other
const PIN = 0.36;                 // a pin's radius, of its hole's width
const OUT = 1.4;                  // how far a pin stands out of the far side of the board, before the board's own thickness
const r3 = (v) => Math.round(v * 1000) / 1000;

/** A box's outline as a ring: from the corner (+x, +y) round against the clock. */
export function ringBox(cx, cy, hx, hy) {
  const corners = [[hx, hy], [-hx, hy], [-hx, -hy], [hx, -hy]], out = [];
  for (let k = 0; k < 4; k++) for (let j = 0; j < RING / 4; j++) { const a = corners[k], b = corners[(k + 1) % 4], f = j / (RING / 4); out.push([cx + a[0] + (b[0] - a[0]) * f, cy + a[1] + (b[1] - a[1]) * f]); }
  return out;
}
/** A circle (or an ellipse) as a ring: from 45°, so its points lie where a box's would. */
export function ringRound(cx, cy, rx, ry = rx) {
  return Array.from({ length: RING }, (_, i) => { const a = Math.PI / 4 + i * 2 * Math.PI / RING; return [cx + rx * Math.cos(a), cy + ry * Math.sin(a)]; });
}
/** A pad's outline as a ring, drawn in by `inset`. */
export function ringOfPad(pad, inset = 0) {
  const w = Math.max(0.05, pad.size[0] - 2 * inset), h = Math.max(0.05, pad.size[1] - 2 * inset), shape = pad.shape ?? 'rect';
  const ring = shape === 'rect' ? ringBox(0, 0, w / 2, h / 2) : shape === 'round' ? ringRound(0, 0, Math.min(w, h) / 2) : ringRound(0, 0, w / 2, h / 2);
  const a = (pad.rot ?? 0) * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
  return ring.map(([x, y]) => [pad.at[0] + c * x - s * y, pad.at[1] + s * x + c * y]);
}

/**
 * The package on a footprint, or null where it says nothing of a body:
 *   kind     'chip' | 'legs' | 'through' | 'block'
 *   body     {at: [x, y, z of its middle], size: [x, y, z]}
 *   metal    [{at: [x, y, z], size: [x, y, z]}]: boxes, along the footprint's axes
 *   wires    [{a: [x, y, z], b: [x, y, z], r}]: round, lying
 *   balls    [{at: [x, y, z], r}]: where a wire bends
 *   pins     [{at: [x, y], r, up}]: round, standing: from `up` above the copper down through the board and out
 *   solder   [{pad, base: ring, top: ring, h, far}]: from the pad's outline up to what it holds; `far`: on the other
 *            side of the board, where a pin comes out
 * `out` is how far the pins stand out of the far side.
 */
export function packageOf(fp) {
  const hint = fp?.body;
  if (!hint?.size) return null;
  const [sx, sy, sz] = hint.size, [bx, by] = hint.at ?? [0, 0];
  let x0 = bx - sx / 2, x1 = bx + sx / 2, y0 = by - sy / 2, y1 = by + sy / 2, z0 = 0;
  const pads = Object.entries(fp.pads ?? {}).map(([name, p]) => {
    const turned = Math.abs(Math.sin((p.rot ?? 0) * Math.PI / 180)) > 0.7;
    return { name, pad: p, x: p.at[0], y: p.at[1], w: turned ? p.size[1] : p.size[0], h: turned ? p.size[0] : p.size[1], drill: p.drill ?? 0 };
  });
  const smd = pads.filter((p) => !p.drill && p.pad.layer !== 'bottom'), through = pads.filter((p) => p.drill);
  const out = { kind: 'block', metal: [], wires: [], balls: [], pins: [], solder: [], out: OUT };

  // a chip: two pads under the two ends of a low body
  const [a, b] = smd, within = (p) => p.x > x0 - 0.1 && p.x < x1 + 0.1 && p.y > y0 - 0.1 && p.y < y1 + 0.1;
  if (!through.length && smd.length === 2 && sz <= 1.8 && within(a) && within(b) && Math.hypot(a.x - b.x, a.y - b.y) > 0.3) {
    const alongX = Math.abs(a.x - b.x) >= Math.abs(a.y - b.y);
    const u = (p) => (alongX ? p.x : p.y), len = (p) => (alongX ? p.w : p.h), across = (p) => (alongX ? p.h : p.w);
    const [lo, hi] = u(a) < u(b) ? [a, b] : [b, a];
    // the body ends a little past the middle of each pad (a toe of the pad is left for the solder), and is no wider than the pads
    const from = Math.max(alongX ? x0 : y0, u(lo) - 0.1 * len(lo)), to = Math.min(alongX ? x1 : y1, u(hi) + 0.1 * len(hi));
    const mid = alongX ? (a.y + b.y) / 2 : (a.x + b.x) / 2, half = Math.min((alongX ? sy : sx) / 2, 0.46 * Math.min(across(a), across(b)));
    const cap = Math.min(0.4 * (to - from), Math.max(0.15, Math.min(0.7, 0.22 * (to - from)))), g = 0.012;
    const box = (c, l, hw, hz, zc) => (alongX ? { at: [c, mid, zc], size: [l, hw * 2, hz] } : { at: [mid, c, zc], size: [hw * 2, l, hz] });
    out.kind = 'chip';
    out.body = box((from + to) / 2, to - from, half, sz, sz / 2);
    for (const [p, c0, c1] of [[lo, from - g, from + cap], [hi, to - cap, to + g]]) {
      out.metal.push(box((c0 + c1) / 2, c1 - c0, half + g, sz + g, (sz + g) / 2));
      const top = alongX ? ringBox((c0 + c1) / 2, mid, (c1 - c0) / 2 + 0.01, half + g + 0.01) : ringBox(mid, (c0 + c1) / 2, half + g + 0.01, (c1 - c0) / 2 + 0.01);
      out.solder.push({ pad: p.name, base: ringOfPad(p.pad, 0.03), top, h: 0.6 * sz, far: false });
    }
    return tidy(out);
  }

  // every other part: each pad by where it lies against the body
  let legs = 0;
  for (const p of smd) {
    // how far inside the body the pad's middle is, from each side (below 0: outside); the side it is nearest
    const sides = [['-x', p.x - x0, p.w], ['+x', x1 - p.x, p.w], ['-y', p.y - y0, p.h], ['+y', y1 - p.y, p.h]];
    const [side, d, len] = sides.reduce((best, s) => (s[1] < best[1] ? s : best));
    const alongX = side.endsWith('x'), sign = side[0] === '+' ? 1 : -1, edge = side === '-x' ? x0 : side === '+x' ? x1 : side === '-y' ? y0 : y1;
    const acrossAt = alongX ? p.y : p.x, wide = alongX ? p.h : p.w;
    // along the way out of the body: 0 at its wall, the pad from p0 to p1
    const p0 = -d - len / 2, p1 = -d + len / 2;
    const box = (c0, c1, hw, zLo, zHi) => (alongX ? { at: [edge + sign * (c0 + c1) / 2, acrossAt, (zLo + zHi) / 2], size: [c1 - c0, hw * 2, zHi - zLo] }
      : { at: [acrossAt, edge + sign * (c0 + c1) / 2, (zLo + zHi) / 2], size: [hw * 2, c1 - c0, zHi - zLo] });
    const ring = (c0, c1, hw) => (alongX ? ringBox(edge + sign * (c0 + c1) / 2, acrossAt, (c1 - c0) / 2, hw) : ringBox(acrossAt, edge + sign * (c0 + c1) / 2, hw, (c1 - c0) / 2));
    if (d < 0) {      // a bent leg: out of the wall at half the body's height, down, and a foot on the pad
      const th = Math.max(0.1, Math.min(0.25, 0.13 * sz)), hw = Math.min(0.35 * wide, 0.6), zm = Math.max(th, sz / 2);
      const toe = p1 - 0.22 * len, heel = Math.max(Math.min(0.2, toe / 2), toe - 0.55 * len);
      out.metal.push(box(-0.05, heel + th / 2, hw, zm - th / 2, zm + th / 2), box(heel - th / 2, heel + th / 2, hw, th / 2, zm), box(heel - th / 2, toe, hw, 0, th));
      out.solder.push({ pad: p.name, base: ringOfPad(p.pad, 0.03), top: ring(heel - th / 2 - 0.01, toe + 0.01, hw + 0.01), h: 0.8 * th, far: false });
      legs++;
    } else if (p1 > 0.05) {      // half under the body: a terminal on its wall, the solder climbing it
      const hw = 0.4 * wide, up = Math.min(0.45 * sz, 0.6);
      out.metal.push(box(-Math.min(0.15, d), 0.03, hw, 0, up));
      out.solder.push({ pad: p.name, base: ringOfPad(p.pad, 0.03), top: ring(-Math.min(0.15, d) - 0.01, 0.04, hw + 0.01), h: 0.7 * up, far: false });
    }
  }
  if (legs) z0 = Math.min(0.1, sz / 4);      // a part on legs stands off the board

  for (const p of through) {
    const r = Math.min(0.6, PIN * p.drill), least = Math.min(p.w, p.h) / 2;
    const cone = Math.max(0.3, Math.min(1.0, 0.9 * (least - r) + 0.25));
    const inside = p.x > x0 - 0.05 && p.x < x1 + 0.05 && p.y > y0 - 0.05 && p.y < y1 + 0.05;
    let up = Math.min(sz / 2, 1.0);
    if (!inside) {      // a wire out of the body, at half its height, bent down into the hole
      up = Math.max(r, Math.min(sz / 2, sz - r));
      const from = [Math.max(x0 + 0.05, Math.min(x1 - 0.05, p.x)), Math.max(y0 + 0.05, Math.min(y1 - 0.05, p.y)), up];
      out.wires.push({ a: from, b: [p.x, p.y, up], r });
      out.balls.push({ at: [p.x, p.y, up], r });
      out.solder.push({ pad: p.name, base: ringOfPad(p.pad, 0.05), top: ringRound(p.x, p.y, r + 0.01), h: 0.18, far: false });
    }
    out.pins.push({ at: [p.x, p.y], r, up });
    out.solder.push({ pad: p.name, base: ringOfPad(p.pad, 0.05), top: ringRound(p.x, p.y, r + 0.01), h: cone, far: true });
  }
  out.kind = through.length ? 'through' : legs ? 'legs' : 'block';
  out.body = { at: [(x0 + x1) / 2, (y0 + y1) / 2, (z0 + sz) / 2], size: [x1 - x0, y1 - y0, sz - z0] };
  return tidy(out);
}

function tidy(out) {
  for (const b of [out.body, ...out.metal]) { b.at = b.at.map(r3); b.size = b.size.map(r3); }
  return out;
}
