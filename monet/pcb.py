"""The board of a Note: its BOARD and its COPPER, plain literals, read and never run by the server.

    BOARD = {
        "outline": [[0, 0], [76, 0], [76, 112], [0, 112]],      # mm, the board seen from above
        "thickness": 1.6,
        "layers": ["top", "in1", "in2", "bottom"],              # its copper, from the top down (two layers: top, bottom)
        "gaps": [0.21, 1.065, 0.21],                            # what lies between them, if not the same everywhere
        "holes": [[30.4, 41.6, 3.2]],                           # x, y, diameter: through the board, no copper
        "footprints": {"R0603": {"pads": {"1": {"at": [-0.8, 0], "size": [0.9, 0.95]}, "2": {"at": [0.8, 0], "size": [0.9, 0.95]}},
                                 "silk": [[-1.6, -0.8, 1.6, -0.8, 0.12]], "body": {"size": [1.6, 0.8, 0.45]}}},
        "parts": {"R1": {"footprint": "R0603", "at": [10, 20], "rot": 90, "value": "10k"}},      # side: "bottom" turns it over
        "rules": {"clearance": 0.15, "width": 0.15},
    }
    COPPER = {
        "nets": {"GND": {"pads": ["R1.2", "C1.2"], "tracks": {"top": [[x1, y1, x2, y2, width], …]}, "vias": [[x, y, drill, diameter], …]}},
        "pours": [{"net": "GND", "layer": "bottom", "outline": [[0.3, 0.3], …], "clearance": 0.3}],
        "silk": {"top": {"lines": [[x1, y1, x2, y2, width]], "text": [[x, y, height, rot, "words"]]}},
    }

BOARD is the shape: build() reads it (`monet.pcb.build(BOARD)`: the board with its holes, and a body on every part:
a Note's own build() where one is given, else a plain block of the footprint's `body`), so moving a part waits for a
build as moving an instance does. COPPER is no shape (a fact, as LIGHTS are): the canvas draws it in the PCB room,
each layer at its height in the stack, and the server works out from it what a check can hold (`facts`):
what is not routed, the smallest clearance, whether the board's pads are joined as the schematic says.

A pad with a `drill` goes through every layer; one without is on the side its part is on. A part on the bottom is
its footprint turned over (x the other way), then turned by `rot`.
"""
import math
import re

from .circuit import NAME_RE, REF_RE, _name, _num, _text, _xy

MAX_ITEMS = 60000
LAYER_RE = re.compile(r"^[a-z][a-z0-9_]{0,15}$")
SHAPES = ("rect", "round", "oval")
COPPER_T = 0.035      # mm: an ounce of copper
PAD_ID = re.compile(r"^([^.\s]{1,24})\.(.{1,48})$")


def _pos(v, what: str, least: float = 0.0, most: float = 1e4) -> float:
    v = _num(v, what)
    if not least < v <= most:
        raise ValueError(f"{what} is more than {least:g} mm")
    return v


def _outline(v, what: str) -> list:
    if not isinstance(v, (list, tuple)) or not 3 <= len(v) <= 2000:
        raise ValueError(f"{what} is a list of at least three corners [x, y], in mm")
    return [_xy(p, what) for p in v]


def clean_footprint(name: str, fp) -> dict:
    if not isinstance(fp, dict):
        raise ValueError(f"footprint {name}: {{pads: {{name: {{at, size, shape, drill}}}}, silk, body}}")
    pads = fp.get("pads") or {}
    if not isinstance(pads, dict) or len(pads) > 2000:
        raise ValueError(f"footprint {name}: pads is a dict, by the pad's name")
    out = {"pads": {}}
    for pad, p in pads.items():
        what = f"footprint {name}, pad {pad}"
        _name(pad, what)
        if not isinstance(p, dict):
            raise ValueError(f"{what}: {{at: [x, y], size: [x, y], shape, rot, drill, layer}}")
        size = p.get("size")
        if not isinstance(size, (list, tuple)) or len(size) != 2:
            raise ValueError(f"{what}: size is [x, y] in mm")
        q = {"at": _xy(p.get("at"), f"{what}: at"), "size": [_pos(size[0], f"{what}: size"), _pos(size[1], f"{what}: size")]}
        if p.get("shape") not in (None, "rect"):
            if p["shape"] not in SHAPES:
                raise ValueError(f"{what}: shape is one of {', '.join(SHAPES)}")
            q["shape"] = p["shape"]
        if p.get("rot"):
            q["rot"] = _num(p["rot"], f"{what}: rot") % 360
        if p.get("drill"):
            q["drill"] = _pos(p["drill"], f"{what}: drill")
        if p.get("layer") not in (None, "top"):
            if p["layer"] != "bottom":
                raise ValueError(f"{what}: layer is top or bottom (as the footprint is drawn, for a part on the top)")
            q["layer"] = "bottom"
        out["pads"][pad] = q
    silk = fp.get("silk") or []
    if not isinstance(silk, (list, tuple)) or len(silk) > 4000:
        raise ValueError(f"footprint {name}: silk is a list of lines [x1, y1, x2, y2, width]")
    if silk:
        out["silk"] = [_line(s, f"footprint {name}: a silk line") for s in silk]
    holes = fp.get("holes") or []
    if holes:
        out["holes"] = [_hole(h, f"footprint {name}: a hole") for h in holes]
    if fp.get("ref"):      # where its reference is written on the silk: x, y, height
        if not isinstance(fp["ref"], (list, tuple)) or len(fp["ref"]) != 3:
            raise ValueError(f"footprint {name}: ref is [x, y, height]: where the part's reference is written")
        out["ref"] = [_num(fp["ref"][0], "ref"), _num(fp["ref"][1], "ref"), _pos(fp["ref"][2], "ref", most=100)]
    body = fp.get("body")
    if body:
        if not isinstance(body, dict) or not isinstance(body.get("size"), (list, tuple)) or len(body["size"]) != 3:
            raise ValueError(f"footprint {name}: body is {{size: [x, y, z], at: [x, y]}}: the block its part is drawn as")
        out["body"] = {"size": [_pos(v, f"footprint {name}: body") for v in body["size"]]}
        if body.get("at"):
            out["body"]["at"] = _xy(body["at"], f"footprint {name}: body at")
    return out


def _line(s, what: str) -> list:
    if not isinstance(s, (list, tuple)) or len(s) != 5:
        raise ValueError(f"{what} is [x1, y1, x2, y2, width]")
    return [*(_num(v, what) for v in s[:4]), _pos(s[4], f"{what}: width", most=100)]


def _hole(h, what: str) -> list:
    if not isinstance(h, (list, tuple)) or len(h) != 3:
        raise ValueError(f"{what} is [x, y, diameter]")
    return [_num(h[0], what), _num(h[1], what), _pos(h[2], what, most=100)]


def clean_board(board) -> dict:
    """A BOARD as the canvas or an agent may write it. ValueError says what is wrong."""
    if board is None:
        return {}
    if not isinstance(board, dict):
        raise ValueError("BOARD is a dict: {outline, thickness, layers, holes, footprints, parts, rules}")
    unknown = set(board) - {"outline", "thickness", "layers", "gaps", "holes", "footprints", "parts", "rules"}
    if unknown:
        raise ValueError(f"BOARD does not know {', '.join(sorted(map(str, unknown)))}")
    out = {"outline": _outline(board.get("outline"), "BOARD outline"), "thickness": _pos(board.get("thickness", 1.6), "BOARD thickness", most=20)}
    layers = board.get("layers") or ["top", "bottom"]
    if not isinstance(layers, (list, tuple)) or not 1 <= len(layers) <= 16 or len(set(layers)) != len(layers) \
            or any(not isinstance(n, str) or not LAYER_RE.match(n) for n in layers):
        raise ValueError("BOARD layers is the list of its copper layers from the top down: [\"top\", \"bottom\"], or with in1, in2 between")
    out["layers"] = list(layers)
    gaps = board.get("gaps")
    if gaps:
        if not isinstance(gaps, (list, tuple)) or len(gaps) != len(layers) - 1:
            raise ValueError("BOARD gaps is what lies between each two layers, in mm: one fewer than the layers")
        out["gaps"] = [_pos(g, "a gap of the stack", most=20) for g in gaps]
    if board.get("holes"):
        if not isinstance(board["holes"], (list, tuple)) or len(board["holes"]) > 2000:
            raise ValueError("BOARD holes is a list of [x, y, diameter]")
        out["holes"] = [_hole(h, "a hole") for h in board["holes"]]
    fps = board.get("footprints") or {}
    if not isinstance(fps, dict) or len(fps) > 1000:
        raise ValueError("BOARD footprints is a dict, by name")
    out["footprints"] = {_name(k, "a footprint"): clean_footprint(k, v) for k, v in fps.items()}
    parts = board.get("parts") or {}
    if not isinstance(parts, dict) or len(parts) > 5000:
        raise ValueError("BOARD parts is a dict, by reference: {\"R1\": {footprint, at, rot}}")
    out["parts"] = {}
    for ref, p in parts.items():
        if not REF_RE.match(ref) or not isinstance(p, dict):
            raise ValueError(f"part {ref!r} of the board: a reference such as R1, and {{footprint, at: [x, y], rot, side}}")
        if p.get("footprint") not in out["footprints"]:
            raise ValueError(f"part {ref} of the board: no footprint {p.get('footprint')!r} in BOARD footprints")
        q = {"footprint": p["footprint"], "at": _xy(p.get("at", [0, 0]), f"part {ref}: at")}
        if p.get("rot"):
            q["rot"] = _num(p["rot"], f"part {ref}: rot") % 360
        if p.get("side") not in (None, "top"):
            if p["side"] != "bottom":
                raise ValueError(f"part {ref}: side is top or bottom")
            q["side"] = "bottom"
        if p.get("value") not in (None, ""):
            q["value"] = _text(str(p["value"]), f"part {ref}: value", 80)
        out["parts"][ref] = q
    rules = board.get("rules") or {}
    if not isinstance(rules, dict) or set(rules) - {"clearance", "width", "edge", "drill"}:
        raise ValueError("BOARD rules is {clearance, width, edge, drill}, each in mm")
    out["rules"] = {k: _pos(v, f"the rule {k}", most=50) for k, v in rules.items()}
    return out


def clean_copper(copper, board: dict | None = None) -> dict:
    """A COPPER as the canvas or an agent may write it, for this board (its layers). ValueError says what is wrong."""
    if copper is None:
        return {}
    if not isinstance(copper, dict) or set(copper) - {"nets", "pours", "silk"}:
        raise ValueError("COPPER is a dict: {nets, pours, silk}")
    layers = (board or {}).get("layers") or ["top", "bottom"]
    out, count = {"nets": {}}, 0
    nets = copper.get("nets") or {}
    if not isinstance(nets, dict) or len(nets) > 5000:
        raise ValueError("COPPER nets is a dict, by the net's name")
    for name, n in nets.items():
        _name(name, "a net")
        if not isinstance(n, dict) or set(n) - {"pads", "tracks", "vias"}:
            raise ValueError(f"net {name}: {{pads: [\"R1.1\", …], tracks: {{layer: [[x1, y1, x2, y2, width], …]}}, vias: [[x, y, drill, diameter], …]}}")
        q = {}
        pads = n.get("pads") or []
        if not isinstance(pads, (list, tuple)) or any(not isinstance(p, str) or not PAD_ID.match(p) for p in pads):
            raise ValueError(f"net {name}: pads is a list of pads by part and name: \"R1.1\"")
        if pads:
            q["pads"] = list(pads)
        tracks = n.get("tracks") or {}
        if not isinstance(tracks, dict) or set(tracks) - set(layers):
            raise ValueError(f"net {name}: tracks is a dict by layer ({', '.join(layers)})")
        for layer, segs in tracks.items():
            if not isinstance(segs, (list, tuple)):
                raise ValueError(f"net {name}, {layer}: a list of tracks [x1, y1, x2, y2, width]")
            count += len(segs)
            if segs:
                q.setdefault("tracks", {})[layer] = [_line(s, f"net {name}, {layer}: a track") for s in segs]
        vias = n.get("vias") or []
        if not isinstance(vias, (list, tuple)):
            raise ValueError(f"net {name}: vias is a list of [x, y, drill, diameter]")
        count += len(vias)
        if vias:
            q["vias"] = []
            for v in vias:
                if not isinstance(v, (list, tuple)) or len(v) != 4:
                    raise ValueError(f"net {name}: a via is [x, y, drill, diameter]")
                q["vias"].append([_num(v[0], "a via"), _num(v[1], "a via"), _pos(v[2], "a via's drill", most=20), _pos(v[3], "a via's diameter", most=20)])
        if count > MAX_ITEMS:
            raise ValueError(f"COPPER has at most {MAX_ITEMS} tracks and vias")
        out["nets"][name] = q
    pours = copper.get("pours") or []
    if not isinstance(pours, (list, tuple)) or len(pours) > 200:
        raise ValueError("COPPER pours is a list: {net, layer, outline, clearance}")
    if pours:
        out["pours"] = []
        for p in pours:
            if not isinstance(p, dict) or p.get("layer") not in layers:
                raise ValueError(f"a pour is {{net, layer ({', '.join(layers)}), outline: [[x, y], …], clearance}}")
            out["pours"].append({"net": _name(p.get("net"), "a pour's net"), "layer": p["layer"], "outline": _outline(p.get("outline"), "a pour's outline"),
                                 "clearance": _pos(p.get("clearance", 0.3), "a pour's clearance", most=20)})
    silk = copper.get("silk") or {}
    if not isinstance(silk, dict) or set(silk) - {"top", "bottom"}:
        raise ValueError("COPPER silk is {top: {lines, text}, bottom: {lines, text}}")
    for side, s in silk.items():
        if not isinstance(s, dict) or set(s) - {"lines", "text"}:
            raise ValueError("silk of a side is {lines: [[x1, y1, x2, y2, width]], text: [[x, y, height, rot, words]]}")
        q = {}
        if s.get("lines"):
            if not isinstance(s["lines"], (list, tuple)) or len(s["lines"]) > MAX_ITEMS:
                raise ValueError("silk lines is a list of [x1, y1, x2, y2, width]")
            q["lines"] = [_line(x, "a silk line") for x in s["lines"]]
        if s.get("text"):
            if not isinstance(s["text"], (list, tuple)) or len(s["text"]) > 5000:
                raise ValueError("silk text is a list of [x, y, height, rot, words]")
            q["text"] = []
            for t in s["text"]:
                if not isinstance(t, (list, tuple)) or len(t) != 5:
                    raise ValueError("a silk text is [x, y, height, rot, words]")
                q["text"].append([_num(t[0], "a text"), _num(t[1], "a text"), _pos(t[2], "a text's height", most=100), _num(t[3], "a text's rot") % 360, _text(t[4], "a silk text", 120)])
        if q:
            out.setdefault("silk", {})[side] = q
    return out


# ---- where things are ---------------------------------------------------------------------------------------
def stack(board: dict) -> dict:
    """{layer: z of its copper, mm from the underside of the board}: the top layer on the top face, the bottom one
    on the underside, the inner ones between by `gaps` (evenly, where none are given)."""
    layers, t = board.get("layers") or ["top", "bottom"], board.get("thickness", 1.6)
    if len(layers) == 1:
        return {layers[0]: t}
    gaps = board.get("gaps") or [1.0] * (len(layers) - 1)
    total, z, out = sum(gaps), t, {}
    for name, gap in zip(layers, [*gaps, 0]):
        out[name] = round(z, 4)
        z -= gap * t / total
    out[layers[-1]] = 0.0
    return out


def moved(part: dict, x: float, y: float) -> tuple:
    """A point of a part's footprint on the board: turned over for the bottom, turned by rot, put at the part."""
    if part.get("side") == "bottom":
        x = -x
    a = math.radians(part.get("rot", 0))
    c, s = math.cos(a), math.sin(a)
    return (part["at"][0] + c * x - s * y, part["at"][1] + s * x + c * y)


def pads_of(board: dict) -> dict:
    """{pad id: {"at", "size", "shape", "rot", "drill", "layer" (None: through every layer), "part"}} on the board."""
    out, layers = {}, board.get("layers") or ["top", "bottom"]
    for ref, part in (board.get("parts") or {}).items():
        fp = (board.get("footprints") or {}).get(part.get("footprint")) or {}
        under = part.get("side") == "bottom"
        for name, pad in (fp.get("pads") or {}).items():
            x, y = moved(part, *pad["at"])
            turn = (-pad.get("rot", 0) if under else pad.get("rot", 0)) + part.get("rot", 0)
            below = (pad.get("layer") == "bottom") != under
            out[f"{ref}.{name}"] = {"at": [round(x, 4), round(y, 4)], "size": pad["size"], "shape": pad.get("shape", "rect"), "rot": turn % 360,
                                    "drill": pad.get("drill"), "layer": None if pad.get("drill") else layers[-1] if below else layers[0], "part": ref}
    return out


def holes_of(board: dict, vias: bool = False, copper: dict | None = None) -> list:
    """[[x, y, diameter]] of everything drilled: the board's own holes, its footprints' and the pads'."""
    out = [list(h) for h in board.get("holes") or []]
    for part in (board.get("parts") or {}).values():
        fp = (board.get("footprints") or {}).get(part.get("footprint")) or {}
        for h in fp.get("holes") or []:
            out.append([*moved(part, h[0], h[1]), h[2]])
        for pad in (fp.get("pads") or {}).values():
            if pad.get("drill"):
                out.append([*moved(part, *pad["at"]), pad["drill"]])
    if vias:
        out += [[v[0], v[1], v[2]] for n in ((copper or {}).get("nets") or {}).values() for v in n.get("vias") or []]
    return [[round(x, 4), round(y, 4), d] for x, y, d in out]


# ---- distances between pieces of copper ------------------------------------------------------------------------
def _pad_core(pad: dict) -> tuple:
    """(points, radius): a pad as a point, a line or a box, grown by a radius."""
    (x, y), (w, h), a = pad["at"], pad["size"], math.radians(pad["rot"])
    c, s = math.cos(a), math.sin(a)
    at = lambda u, v: (x + c * u - s * v, y + s * u + c * v)
    if pad["shape"] == "round" or (pad["shape"] == "oval" and abs(w - h) < 1e-6):
        return [at(0, 0)], min(w, h) / 2
    if pad["shape"] == "oval":
        r = min(w, h) / 2
        return ([at(-(w / 2 - r), 0), at(w / 2 - r, 0)] if w > h else [at(0, -(h / 2 - r)), at(0, h / 2 - r)]), r
    return [at(-w / 2, -h / 2), at(w / 2, -h / 2), at(w / 2, h / 2), at(-w / 2, h / 2)], 0.0


def _seg_point(ax, ay, bx, by, px, py) -> float:
    dx, dy = bx - ax, by - ay
    d = dx * dx + dy * dy
    t = 0.0 if d < 1e-18 else max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / d))
    return math.hypot(px - ax - t * dx, py - ay - t * dy)


def _seg_seg(a, b, c, d) -> float:
    def side(p, q, r):
        return (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0])
    if a != b and c != d:
        d1, d2, d3, d4 = side(c, d, a), side(c, d, b), side(a, b, c), side(a, b, d)
        if ((d1 > 0) != (d2 > 0)) and ((d3 > 0) != (d4 > 0)):
            return 0.0
    return min(_seg_point(*c, *d, *a), _seg_point(*c, *d, *b), _seg_point(*a, *b, *c), _seg_point(*a, *b, *d))


def _inside(poly, p) -> bool:
    x, y, inside = p[0], p[1], False
    for (x1, y1), (x2, y2) in zip(poly, poly[1:] + poly[:1]):
        if (y1 > y) != (y2 > y) and x < x1 + (y - y1) * (x2 - x1) / (y2 - y1):
            inside = not inside
    return inside


def core_distance(a: list, b: list) -> float:
    """How far apart two cores are: each a point, a line (two points) or a convex outline."""
    if len(a) == 1 and len(b) == 1:
        return math.hypot(a[0][0] - b[0][0], a[0][1] - b[0][1])
    if (len(a) > 2 and _inside(a, b[0])) or (len(b) > 2 and _inside(b, a[0])):
        return 0.0
    ea = list(zip(a, a[1:] + a[:1])) if len(a) > 2 else [(a[0], a[-1])]
    eb = list(zip(b, b[1:] + b[:1])) if len(b) > 2 else [(b[0], b[-1])]
    return min(_seg_seg(p, q, r, s) for p, q in ea for r, s in eb)


def shapes(board: dict, copper: dict) -> dict:
    """{layer: [(net, part or None, points, radius, what)]}: every piece of copper on each layer. A pad without a net
    goes by its own id, so it is told apart from every net."""
    layers = board.get("layers") or ["top", "bottom"]
    out = {name: [] for name in layers}
    pad_net = {p: name for name, n in (copper.get("nets") or {}).items() for p in n.get("pads") or []}
    for pid, pad in pads_of(board).items():
        pts, r = _pad_core(pad)
        for name in ([pad["layer"]] if pad["layer"] else layers):
            out[name].append((pad_net.get(pid, f"({pid})"), pad["part"], pts, r, pid))
    for net, n in (copper.get("nets") or {}).items():
        for name, segs in (n.get("tracks") or {}).items():
            out[name] += [(net, None, [(s[0], s[1]), (s[2], s[3])], s[4] / 2, "track") for s in segs]
        for v in n.get("vias") or []:
            for name in layers:
                out[name].append((net, None, [(v[0], v[1])], v[3] / 2, "via"))
    return out


def _near(items: list, reach: float):
    """Pairs (i, j) of pieces whose boxes, grown by `reach`, meet: by a grid, so a board of thousands stays quick."""
    cell, grid, seen = 2.0, {}, set()
    for i, (_, _, pts, r, _) in enumerate(items):
        g = r + reach / 2
        x0, x1 = min(p[0] for p in pts) - g, max(p[0] for p in pts) + g
        y0, y1 = min(p[1] for p in pts) - g, max(p[1] for p in pts) + g
        for cx in range(int(x0 // cell), int(x1 // cell) + 1):
            for cy in range(int(y0 // cell), int(y1 // cell) + 1):
                grid.setdefault((cx, cy), []).append(i)
    for members in grid.values():
        for a in range(len(members)):
            for b in range(a + 1, len(members)):
                pair = (members[a], members[b])
                if pair not in seen:
                    seen.add(pair)
                    yield pair


def facts(board: dict, copper: dict, pad_nets: dict | None = None) -> dict:
    """What is said of a board without building anything: its size and stack, what of each net is not joined by
    copper (`unrouted`: the pieces too many), the smallest clearance between two nets and where the rule is broken,
    the narrowest track and smallest drill, and (pad_nets: {pad id: net} of the schematic) where the board's pads are
    joined otherwise than the schematic says."""
    if not board:
        return {}
    xs, ys = [p[0] for p in board["outline"]], [p[1] for p in board["outline"]]
    rules = {"clearance": 0.15, "width": 0.15, **(board.get("rules") or {})}
    layers, nets = board.get("layers") or ["top", "bottom"], (copper or {}).get("nets") or {}
    pads = pads_of(board)
    by_layer = shapes(board, copper or {})
    # clearance: two nets on one layer (the pads of one part among themselves are the footprint's own business)
    least, broken = None, []
    for name, items in by_layer.items():
        for i, j in _near(items, max(rules["clearance"], 0.5)):
            a, b = items[i], items[j]
            if a[0] == b[0] or (a[1] and a[1] == b[1]):
                continue
            d = core_distance(a[2], b[2]) - a[3] - b[3]
            if least is None or d < least:
                least = d
            if d < rules["clearance"] - 1e-6:
                at = [round((a[2][0][0] + b[2][0][0]) / 2, 2), round((a[2][0][1] + b[2][0][1]) / 2, 2)]
                broken.append({"layer": name, "a": a[0], "b": b[0], "mm": round(max(d, 0.0), 4), "at": at})
    broken.sort(key=lambda v: v["mm"])
    # what of each net copper joins: pads, tracks and vias that touch on a layer; a via and a drilled pad join the layers
    unrouted, pieces_of, ties = 0, {}, 0
    pours = (copper or {}).get("pours") or []
    for net, n in nets.items():
        items = []      # (layer or None, points, radius, pad id or None)
        for pid in n.get("pads") or []:
            if pid in pads:
                pts, r = _pad_core(pads[pid])
                items.append((pads[pid]["layer"], pts, r, pid))
        for name, segs in (n.get("tracks") or {}).items():
            items += [(name, [(s[0], s[1]), (s[2], s[3])], s[4] / 2, None) for s in segs]
        items += [(None, [(v[0], v[1])], v[3] / 2, None) for v in n.get("vias") or []]
        up = list(range(len(items)))

        def find(i):
            while up[i] != i:
                up[i] = up[up[i]]
                i = up[i]
            return i
        for i, j in _near([(None, None, it[1], it[2], None) for it in items], 0.0):
            a, b = items[i], items[j]
            if (a[0] is None or b[0] is None or a[0] == b[0]) and core_distance(a[1], b[1]) <= a[2] + b[2] + 1e-6:
                up[find(i)] = find(j)
        alone = len({find(i) for i in range(len(items))})
        for pour in pours:      # a pour joins what of its net lies in it on its layer (its islands are not looked for)
            if pour["net"] != net:
                continue
            inside = [i for i, it in enumerate(items) if it[0] in (None, pour["layer"]) and _inside(pour["outline"], it[1][0])]
            for i in inside[1:]:
                up[find(i)] = find(inside[0])
        groups = {}
        for i, it in enumerate(items):
            groups.setdefault(find(i), []).append(it[3])
        with_pads = [sorted(p for p in g if p) for g in groups.values() if any(g)]
        ties += alone - len(groups)
        if len(with_pads) > 1:
            unrouted += len(with_pads) - 1
            pieces_of[net] = sorted(with_pads, key=lambda g: (-len(g), g))[:12]
    widths = [s[4] for n in nets.values() for segs in (n.get("tracks") or {}).values() for s in segs]
    drills = [v[2] for n in nets.values() for v in n.get("vias") or []] + [p["drill"] for p in pads.values() if p["drill"]]
    length = sum(math.hypot(s[2] - s[0], s[3] - s[1]) for n in nets.values() for segs in (n.get("tracks") or {}).values() for s in segs)
    out = {"size": [round(max(xs) - min(xs), 3), round(max(ys) - min(ys), 3), board.get("thickness", 1.6)], "layers": len(layers), "stack": stack(board),
           "parts": len(board.get("parts") or {}), "pads": len(pads), "nets": len(nets), "tracks": len(widths),
           "vias": sum(len(n.get("vias") or []) for n in nets.values()), "track_mm": round(length, 1),
           "width_min": min(widths) if widths else None, "drill_min": min(drills) if drills else None,
           "unrouted": unrouted, "pieces": pieces_of, "pour_ties": ties,
           "clearance_mm": None if least is None else round(max(least, 0.0), 4), "clearance_broken": len(broken), "broken": broken[:40], "rules": rules}
    problems = []
    missing = sorted(p for n in nets.values() for p in n.get("pads") or [] if p not in pads)
    if missing:
        problems.append(f"COPPER names pads the board does not have: {', '.join(missing[:8])}{'…' if len(missing) > 8 else ''}")
    twice = sorted({p for p in pads if sum(p in (n.get('pads') or []) for n in nets.values()) > 1})
    if twice:
        problems.append(f"pads in two nets: {', '.join(twice[:8])}")
    if pad_nets is not None:
        out["differs"] = differs(nets, pads, pad_nets)
    out["problems"] = problems
    return out


def differs(nets: dict, pads: dict, pad_nets: dict) -> list:
    """Where the board's pads are joined otherwise than the schematic says: by which pads go together, whatever the
    nets are called on either side. In words, at most 40."""
    on_board = {p: name for name, n in nets.items() for p in n.get("pads") or []}
    out = []
    for p in sorted(set(pad_nets) - set(pads)):
        if pad_nets[p] is not None and p.split(".")[0] in {q.split(".")[0] for q in pads}:
            out.append(f"{p} is in the schematic ({pad_nets[p]}) and its footprint has no such pad")
    groups = {}
    for p in pads:
        if p in pad_nets:
            groups.setdefault(pad_nets[p], []).append(p)
    for name, members in sorted(groups.items(), key=lambda kv: str(kv[0])):
        there = {on_board.get(p) for p in members}
        if len(members) > 1 and (len(there) > 1 or None in there):
            said = ", ".join(f"{p} on {on_board.get(p) or 'nothing'}" for p in sorted(members)[:6])
            out.append(f"{name}: one net in the schematic, and on the board {said}")
    back = {}
    for p, name in on_board.items():
        if p in pad_nets and p in pads:
            back.setdefault(name, set()).add(pad_nets[p])
    for name, said in sorted(back.items()):
        if len(said) > 1:
            out.append(f"{name}: one net on the board, and in the schematic {', '.join(sorted(map(str, said))[:6])}")
    for ref in sorted({p.split(".")[0] for p in pad_nets} - {p.split(".")[0] for p in pads}):
        out.append(f"{ref} is in the schematic and not on the board")
    return out[:40]


def sync(circuit: dict, board: dict, copper: dict | None) -> tuple:
    """The schematic brought onto the board: (circuit, board, copper, what was done, in words).

    Every part of the circuit that goes on a board (not a rail, a ground, a source or a probe) and is not on it yet is
    put beside the outline, to be moved where it goes; one that names no footprint gets its device's usual one
    (`footprints.DEFAULTS`, written into the circuit so it can be changed there). The nets' pads are written again from
    the netlist; tracks and vias stay with their net, and a net the schematic no longer has keeps its copper until it
    is taken away by hand. Nothing on the board is moved or removed."""
    from . import circuit as circuits
    from .footprints import DEFAULTS, footprint
    circuit = {**circuit, "parts": {r: dict(p) for r, p in (circuit.get("parts") or {}).items()}}
    board = {**board, "parts": dict(board.get("parts") or {}), "footprints": dict(board.get("footprints") or {})}
    copper = {**(copper or {}), "nets": {n: dict(v) for n, v in ((copper or {}).get("nets") or {}).items()}}
    xs, ys = [p[0] for p in board["outline"]], [p[1] for p in board["outline"]]
    added, without, x, y, row = [], [], max(xs) + 6.0, max(ys) - 4.0, 0.0
    for ref, part in circuit["parts"].items():
        if part.get("kind") in ("rail", "ground", "probe", "input", "source", "sine", "square"):
            continue
        if not part.get("footprint") and part.get("kind") in DEFAULTS:
            name, pins = DEFAULTS[part["kind"]]
            part["footprint"] = name
            if pins and not part.get("pads"):
                part["pads"] = {pin: [v] if isinstance(v, str) else list(v) for pin, v in pins.items()}
        name = part.get("footprint")
        if not name:
            without.append(ref)
            continue
        if name not in board["footprints"]:
            made = footprint(name)
            if made is None:
                without.append(f"{ref} ({name})")
                continue
            board["footprints"][name] = made
        if ref in board["parts"]:
            if board["parts"][ref].get("footprint") != name and name in board["footprints"]:
                board["parts"][ref] = {**board["parts"][ref], "footprint": name}
            continue
        fp = board["footprints"][name]
        px = [p["at"][0] + s * p["size"][0] / 2 for p in fp["pads"].values() for s in (-1, 1)] or [-1, 1]
        py = [p["at"][1] + s * p["size"][1] / 2 for p in fp["pads"].values() for s in (-1, 1)] or [-1, 1]
        w, h = max(px) - min(px) + 2.0, max(py) - min(py) + 2.0
        if y - h < min(ys) - 1e-6 and y < max(ys) - 4.0 - 1e-6:      # the column is full: the next one
            x, y, row = x + row + 2.0, max(ys) - 4.0, 0.0
        board["parts"][ref] = {"footprint": name, "at": [round(x - min(px) + 1.0, 2), round(y - max(py) - 1.0, 2)],
                               **({"value": part["value"]} if part.get("value") else {})}
        y, row = y - h, max(row, w)
        added.append(ref)
    board, circuit = clean_board(board), circuits.clean(circuit)
    pads, wanted = pads_of(board), {}
    for pid, net in circuits.board_nets(circuit).items():
        if net and pid in pads:
            wanted.setdefault(net, []).append(pid)
    single = {n for n, ps in wanted.items() if len(ps) < 2 and not copper["nets"].get(n, {}).get("tracks")}
    for name in list(copper["nets"]):
        n = copper["nets"][name] = {**copper["nets"][name], "pads": wanted.pop(name, [])}
        if not n["pads"] and not any(n.get("tracks", {}).values()) and not n.get("vias"):
            del copper["nets"][name]
    for name, ps in wanted.items():
        if name not in single:
            copper["nets"][name] = {"pads": ps}
    copper = clean_copper(copper, board)
    said = [f"{len(added)} part{'' if len(added) == 1 else 's'} put beside the board: {', '.join(added[:12])}{'…' if len(added) > 12 else ''}" if added else "no new parts",
            f"{len(copper['nets'])} nets on the pads"]
    if without:
        said.append(f"no footprint for {', '.join(without[:12])}{'…' if len(without) > 12 else ''}: name one in the part's card (as {', '.join(EXAMPLE_NAMES)}), or give the board its own")
    return circuit, board, copper, " · ".join(said)


EXAMPLE_NAMES = ("R0805", "SOT23", "SOIC14", "DIP8", "HDR1x4")


def measurements(facts_: dict | None) -> dict:
    """What a check can hold of a board: pcb.unrouted, pcb.clearance_mm, pcb.clearance_broken, pcb.width_min,
    pcb.drill_min, pcb.layers, pcb.parts, pcb.vias, pcb.track_mm, pcb.differs (from the schematic)."""
    if not facts_:
        return {}
    out = {f"pcb.{k}": facts_[k] for k in ("unrouted", "clearance_mm", "clearance_broken", "width_min", "drill_min", "layers", "parts", "vias", "track_mm")
           if facts_.get(k) is not None}
    if "differs" in facts_:
        out["pcb.differs"] = len(facts_["differs"])
    return out


# ---- the board as a shape: on the agent's computer, in a Note's build() -------------------------------------------
def build(board: dict, bodies: dict | None = None, blocks: bool = True):
    """The board as build123d makes it: the sheet with every hole drilled (named `board`), and a body on each part,
    named by its reference. bodies: {reference or footprint: a shape, or a function that makes one}, drawn as it sits
    on the top of a board at its footprint's origin, z up from the copper; where there is none, a plain block of the
    footprint's `body` (blocks=False: nothing). Vias are not drilled: there are hundreds, and nothing fits in them."""
    from build123d import Align, Box, Compound, Cylinder, Polygon, Pos, Rot, extrude
    board = clean_board(board)
    t = board["thickness"]
    sheet = extrude(Polygon(*[tuple(p) for p in board["outline"]], align=None), amount=t)
    drills = [Pos(x, y, t / 2) * Cylinder(d / 2, t * 2) for x, y, d in holes_of(board)]
    if drills:
        sheet = sheet.cut(*drills)
    sheet.label = "board"
    out, made = [sheet], {}
    for ref, part in board["parts"].items():
        given = (bodies or {}).get(ref, (bodies or {}).get(part["footprint"]))
        if given is None and blocks:
            hint = board["footprints"][part["footprint"]].get("body")
            if hint:
                key = ("block", part["footprint"])
                if key not in made:
                    sx, sy, sz = hint["size"]
                    made[key] = Pos(*hint.get("at", [0, 0]), 0) * Box(sx, sy, sz, align=(Align.CENTER, Align.CENTER, Align.MIN))
                given = made[key]
        if given is None:
            continue
        if callable(given):
            key = ("made", id(given))
            if key not in made:
                made[key] = given()
            given = made[key]
        if hasattr(given, "part") and not hasattr(given, "wrapped"):
            given = given.part
        x, y = part["at"]
        where = Pos(x, y, t) * Rot(0, 0, part.get("rot", 0)) if part.get("side") != "bottom" else Pos(x, y, 0) * Rot(0, 0, part.get("rot", 0)) * Rot(0, 180, 0)
        body = where * given
        body.label = ref
        out.append(body)
    return Compound(children=out)
