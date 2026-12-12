"""An Eagle (or Fusion Electronics) schematic and board brought in as a Note: its CIRCUIT, BOARD and COPPER.

    python -m monet.eagle <design.sch> <design.brd> [note.py]        (monet.py eagle … does the same)

Standard library only, and run where the files are: on the person's computer, by them or their agent. The server
never reads an Eagle file. What comes over:

- the schematic as it is drawn: every symbol of the design's own library (lines, pins and their names), the parts where
  they stand on their sheets, the wires and the labels; each pin's net by name, as Eagle keeps it, so the netlist is
  Eagle's whatever the drawing joins. A resistor, capacitor, coil, diode, LED or transistor is told what it is
  (`kind`), so the canvas can simulate it; a supply symbol becomes a rail or a ground.
- the board: its outline and holes, the copper layers of its layer setup, every package as a footprint (pads, silk,
  and a plain block for a body: as high as its IPC name says, SOIC127P600X175 is 1.75 mm, else a guess by what it is),
  the parts where they sit, and the copper: tracks by net and layer, vias, pours (as outlines: the canvas fills them),
  the silk's lines and words.

What does not: curves in a board's outline and pours are taken as their chords, a pad's offset and a slot's length are
left out, a part of several gates is drawn as its first.
"""
import math
import re
import sys
import xml.etree.ElementTree as ET
from pathlib import Path

from . import note as notes
from .circuit import clean as clean_circuit
from .pcb import clean_board, clean_copper

LENGTH = {"point": 0.0, "short": 2.54, "middle": 5.08, "long": 7.62}
# a deviceset's prefix and name -> the device the canvas can simulate
KINDS = ((r"^R", r".*", "resistor"), (r"^C", r".*", "capacitor"), (r"^L", r"^(?!FB|FERRITE)", "inductor"), (r"^(D|LED)", r"LED", "led"),
         (r"^D", r"ZENER", "zener"), (r"^D", r".*", "diode"), (r"^(Q|T)", r"PNP", "pnp"), (r"^(Q|T)", r"NPN", "npn"),
         (r"^(Q|T|M)", r"PMOS|P-?CH|P-MOS", "pmos"), (r"^(Q|T|M)", r"NMOS|N-?CH|N-MOS|MOSFET", "nmos"))
# how high a part stands, in mm, where its package's name does not say (IPC names end in X<height in 1/100 mm>)
HEIGHTS = ((r"HR9111|RJ45|MAGJACK", 13.4), (r"2EDG|TERMINAL|KF2|MKDS", 9.2), (r"ESP32-WROOM|WROOM|WROVER", 3.2), (r"TYPE-C|USB", 3.3),
           (r"^\d+X\d+$|PINHD|HEADER", 8.5), (r"LPS|IND", 1.5), (r"SOT|SOD", 1.1), (r"OSC|XTAL|CRYSTAL", 0.9), (r"FUS", 1.3))


def mm(text: str | None, default: float = 0.0) -> float:
    """A length as Eagle's design rules write one: 6mil, 0.3mm, 10mic, or a bare number of millimetres."""
    m = re.match(r"^\s*(-?[0-9.]+)\s*(mil|mm|mic|inch)?\s*$", text or "")
    if not m:
        return default
    return round(float(m.group(1)) * {"mil": 0.0254, "mm": 1.0, "mic": 0.001, "inch": 25.4, None: 1.0}[m.group(2)], 4)


def f(e, k: str, default: float = 0.0) -> float:
    return round(float(e.get(k, default)), 4)


def turn(rot: str | None) -> tuple:
    """(degrees, mirrored) of an Eagle rotation: R90, MR180, SR270."""
    m = re.match(r"^S?(M?)S?R([0-9.]+)$", rot or "R0")
    return (float(m.group(2)) % 360 if m else 0.0, bool(m and m.group(1)))


def chord(w) -> list:
    """A wire as points: its two ends, or, where it is an arc (`curve`), points along it."""
    x1, y1, x2, y2, curve = f(w, "x1"), f(w, "y1"), f(w, "x2"), f(w, "y2"), float(w.get("curve", 0))
    if abs(curve) < 1:
        return [(x1, y1), (x2, y2)]
    a = math.radians(curve)
    d = math.hypot(x2 - x1, y2 - y1)
    r = d / 2 / math.sin(abs(a) / 2)
    h = math.sqrt(max(r * r - d * d / 4, 0.0)) * (1 if abs(curve) < 180 else -1) * (1 if curve > 0 else -1)
    cx, cy = (x1 + x2) / 2 - h * (y2 - y1) / d, (y1 + y2) / 2 + h * (x2 - x1) / d
    start = math.atan2(y1 - cy, x1 - cx)
    n = max(2, int(abs(curve) / 15))
    return [(round(cx + r * math.cos(start + a * k / n), 4), round(cy + r * math.sin(start + a * k / n), 4)) for k in range(n + 1)]


# ---- the schematic ------------------------------------------------------------------------------------------------
def symbol(sym) -> dict:
    """An Eagle symbol as one of a circuit's own: what is drawn, and the pins with where a wire joins each."""
    draw, pins, label = [], {}, None
    for e in sym:
        if e.tag == "wire":
            pts = chord(e)
            draw.append(["line", *pts[0], *pts[1]] if len(pts) == 2 else ["poly", [v for p in pts for v in p]])
        elif e.tag == "rectangle":
            x1, y1, x2, y2 = f(e, "x1"), f(e, "y1"), f(e, "x2"), f(e, "y2")
            draw.append(["fill", [x1, y1, x2, y1, x2, y2, x1, y2]])
        elif e.tag == "circle":
            draw.append(["circle", f(e, "x"), f(e, "y"), f(e, "radius")])
        elif e.tag == "polygon":
            draw.append(["fill", [v for p in e.findall("vertex") for v in (f(p, "x"), f(p, "y"))]])
        elif e.tag == "text":
            words, size = (e.text or "").strip(), f(e, "size", 1.778)
            if words.upper() == ">NAME":
                label = [f(e, "x"), round(f(e, "y") + size / 2, 4)]
            elif words and not words.startswith(">"):
                draw.append(["text", f(e, "x"), round(f(e, "y") + size / 2, 4), words[:80], size, "l"])
            elif words.upper() == ">VALUE":
                draw.append(["text", f(e, "x"), round(f(e, "y") + size / 2, 4), "{value}", size, "l"])
        elif e.tag == "pin":
            p = {"at": [f(e, "x"), f(e, "y")]}
            rot = int(turn(e.get("rot"))[0])
            if rot:
                p["rot"] = rot
            if LENGTH.get(e.get("length", "long"), 7.62):
                p["len"] = LENGTH.get(e.get("length", "long"), 7.62)
            if e.get("visible") in ("off", "pad"):
                p["show"] = False
            pins[e.get("name")] = p
    out = {"pins": pins, "draw": draw}
    if label:
        out["label"] = label
    return out


def kind_of(prefix: str, name: str, pins: int) -> str | None:
    for pre, pat, kind in KINDS:
        if re.match(pre, prefix or "", re.I) and re.search(pat, name or "", re.I):
            if (kind in ("resistor", "capacitor", "inductor", "diode", "led", "zener") and pins != 2) or (kind in ("npn", "pnp", "nmos", "pmos") and pins != 3):
                return None
            return kind
    return None


def circuit(sch_path: Path) -> dict:
    """The CIRCUIT of an Eagle schematic."""
    root = ET.parse(sch_path).getroot()
    sch = root.find("drawing/schematic")
    if sch is None:
        raise ValueError(f"{Path(sch_path).name} is not an Eagle schematic (no <schematic> in it)")
    symbols, sets = {}, {}
    for lib in sch.iter("library"):
        for s in lib.iter("symbol"):
            symbols[(lib.get("name"), s.get("name"))] = s
        for ds in lib.iter("deviceset"):
            sets[(lib.get("name"), ds.get("name"))] = ds
    out = {"parts": {}, "symbols": {}, "wires": [], "labels": [], "text": [], "sheets": []}
    parts = {p.get("name"): p for p in sch.find("parts")}
    nets_of = {}      # (part, pin) -> net
    for si, sheet in enumerate(sch.find("sheets"), 1):
        for net in sheet.find("nets") if sheet.find("nets") is not None else []:
            for seg in net:
                for e in seg:
                    if e.tag == "pinref":
                        nets_of[(e.get("part"), e.get("pin"))] = net.get("name")
                    elif e.tag == "wire":
                        pts = chord(e)
                        out["wires"] += [[*a, *b] + ([si] if si > 1 else []) for a, b in zip(pts, pts[1:])]
                    elif e.tag == "label":
                        rot = int(turn(e.get("rot"))[0])
                        out["labels"].append({"net": net.get("name"), "at": [f(e, "x"), f(e, "y")], **({"rot": rot} if rot else {}), **({"sheet": si} if si > 1 else {})})
        for t in sheet.find("plain").findall("text") if sheet.find("plain") is not None else []:
            if (t.text or "").strip():
                out["text"].append({"at": [f(t, "x"), f(t, "y")], "text": t.text.strip()[:400], "size": f(t, "size", 1.778), **({"sheet": si} if si > 1 else {})})
        out["sheets"].append(f"sheet {si}")
        seen = set()
        for inst in sheet.find("instances") if sheet.find("instances") is not None else []:
            ref = inst.get("part")
            part = parts.get(ref)
            ds = sets.get((part.get("library"), part.get("deviceset"))) if part is not None else None
            if ds is None or ref in seen:
                continue
            gate = next((g for g in ds.iter("gate") if g.get("name") == inst.get("gate")), None)
            sym = symbols.get((part.get("library"), gate.get("symbol"))) if gate is not None else None
            if sym is None or not sym.findall("pin"):      # a frame, a logo: no part of the circuit
                continue
            seen.add(ref)
            name = gate.get("symbol")
            if name not in out["symbols"]:
                out["symbols"][name] = symbol(sym)
            pins = out["symbols"][name]["pins"]
            rot, mirrored = turn(inst.get("rot"))
            row = {"symbol": name, "at": [f(inst, "x"), f(inst, "y")]}
            supply = all(p.get("direction") == "sup" for p in sym.findall("pin"))
            net = nets_of.get((ref, next(iter(pins))))
            if supply and net:
                row["kind"] = "ground" if re.match(r"^(A|D|P)?(GND|VSS|0V)", net, re.I) else "rail"
                row["value"] = net
            else:
                kind = kind_of(ds.get("prefix"), ds.get("name"), len(pins))
                if kind:
                    row["kind"] = kind
                if part.get("value") or ds.get("name"):
                    row["value"] = (part.get("value") or ds.get("name"))[:80]
            if int(rot):
                row["rot"] = int(rot)
            if mirrored:
                row["mirror"] = True
            if si > 1:
                row["sheet"] = si
            mine = {pin: nets_of[(ref, pin)] for pin in pins if (ref, pin) in nets_of}
            if mine and not supply:
                row["nets"] = mine
            device = next((d for d in ds.iter("device") if d.get("name") == (part.get("device") or "")), None)
            if device is not None and device.get("package"):
                row["footprint"] = device.get("package")
                pads = {c.get("pin"): c.get("pad").split() for c in device.iter("connect") if c.get("gate") == gate.get("name")}
                pads = {pin: v for pin, v in pads.items() if pin in pins and v != [pin]}
                if pads:
                    row["pads"] = pads
            out["parts"][ref if not ref.startswith(("+", "-")) else "#" + ref[1:]] = row
    if not out["text"]:
        del out["text"]
    return clean_circuit(out)


# ---- the board ----------------------------------------------------------------------------------------------------
def layer_names(setup: str | None, used: set) -> dict:
    """{Eagle's layer number: its name here}, the copper from the top down: 1 top, 16 bottom, 2 … 15 in1 … in14."""
    numbers = sorted({int(n) for n in re.findall(r"\d+", setup or "")} | {n for n in used if 1 <= n <= 16}) or [1, 16]
    if len(numbers) == 1:
        numbers = sorted(set(numbers) | {1, 16})
    return {n: "top" if n == 1 else "bottom" if n == 16 else f"in{n - 1}" for n in numbers}


def outline(wires: list) -> list:
    """The corners of a board from the wires of its Dimension layer, taken in turn round it."""
    segs = [chord(w) for w in wires]
    if not segs:
        return []
    path, rest = list(segs[0]), segs[1:]
    near = lambda a, b: abs(a[0] - b[0]) < 0.01 and abs(a[1] - b[1]) < 0.01
    while rest:
        nxt = next((s for s in rest if near(s[0], path[-1]) or near(s[-1], path[-1])), None)
        if nxt is None:
            break
        rest.remove(nxt)
        path += (nxt if near(nxt[0], path[-1]) else nxt[::-1])[1:]
    if near(path[0], path[-1]):
        path.pop()
    if rest or len(path) < 3:      # not one closed line: the box round all of it
        xs, ys = [p[0] for s in segs for p in s], [p[1] for s in segs for p in s]
        return [[min(xs), min(ys)], [max(xs), min(ys)], [max(xs), max(ys)], [min(xs), max(ys)]]
    return [list(p) for p in path]


def height_of(name: str, drilled: bool) -> float:
    m = re.search(r"X(\d{2,3})(?:-\d+N?)?$", name)
    if m and not re.match(r"^\d+X\d+$", name):
        return round(int(m.group(1)) / 100, 2)
    for pat, h in HEIGHTS:
        if re.search(pat, name, re.I):
            return h
    return 6.0 if drilled else 1.0


def footprint(pkg, rules: dict) -> dict:
    pads, silk, holes, doc, ref = {}, [], [], [], None
    for e in pkg:
        if e.tag == "smd":
            p = {"at": [f(e, "x"), f(e, "y")], "size": [f(e, "dx"), f(e, "dy")]}
            if int(e.get("roundness", 0)) >= 90:
                p["shape"] = "oval"
            if turn(e.get("rot"))[0]:
                p["rot"] = turn(e.get("rot"))[0]
            if e.get("layer") == "16":
                p["layer"] = "bottom"
            pads[e.get("name")] = p
        elif e.tag == "pad":
            drill = f(e, "drill")
            ring = min(max(0.25 * drill, rules["ring_min"]), rules["ring_max"])
            d = f(e, "diameter") or round(drill + 2 * ring, 4)
            shape = e.get("shape", "round")
            p = {"at": [f(e, "x"), f(e, "y")], "size": [d * 2, d] if shape == "long" else [d, d], "drill": drill,
                 "shape": "rect" if shape == "square" else "oval" if shape == "long" else "round"}
            if turn(e.get("rot"))[0]:
                p["rot"] = turn(e.get("rot"))[0]
            pads[e.get("name")] = p
        elif e.tag == "hole":
            holes.append([f(e, "x"), f(e, "y"), f(e, "drill")])
        elif e.tag == "wire" and e.get("layer") in ("21", "51"):
            pts = chord(e)
            (silk if e.get("layer") == "21" else doc).extend([*a, *b, max(f(e, "width"), 0.1)] for a, b in zip(pts, pts[1:]))
        elif e.tag == "circle" and e.get("layer") == "21" and f(e, "radius") > 0:
            x, y, r = f(e, "x"), f(e, "y"), f(e, "radius")
            ring = [(round(x + r * math.cos(k * math.pi / 6), 4), round(y + r * math.sin(k * math.pi / 6), 4)) for k in range(13)]
            silk += [[*a, *b, max(f(e, "width"), 0.1)] for a, b in zip(ring, ring[1:])]
        elif e.tag == "text" and (e.text or "").strip().upper() == ">NAME":
            ref = [f(e, "x"), f(e, "y"), f(e, "size", 1.0)]
    out = {"pads": pads}
    if silk:
        out["silk"] = silk
    if holes:
        out["holes"] = holes
    if ref:
        out["ref"] = ref
    box = doc or silk
    pts = [(s[0], s[1]) for s in box] + [(s[2], s[3]) for s in box] or [tuple(p["at"]) for p in pads.values()]
    if pts:      # a plain block where the part's drawing is: what stands on the board until a Note draws it better
        x0, x1, y0, y1 = min(p[0] for p in pts), max(p[0] for p in pts), min(p[1] for p in pts), max(p[1] for p in pts)
        if x1 - x0 > 0.05 and y1 - y0 > 0.05:
            out["body"] = {"size": [round(x1 - x0, 3), round(y1 - y0, 3), height_of(pkg.get("name"), any(p.get("drill") for p in pads.values()))],
                           "at": [round((x0 + x1) / 2, 3), round((y0 + y1) / 2, 3)]}
    return out


def board(brd_path: Path) -> tuple:
    """(BOARD, COPPER) of an Eagle board."""
    root = ET.parse(brd_path).getroot()
    brd = root.find("drawing/board")
    if brd is None:
        raise ValueError(f"{Path(brd_path).name} is not an Eagle board (no <board> in it)")
    said = {p.get("name"): p.get("value") for p in brd.iter("param")}
    rules = {"ring_min": mm(said.get("rlMinPadTop"), 0.25), "ring_max": mm(said.get("rlMaxPadTop"), 0.5), "via_ring": mm(said.get("rlMinViaOuter"), 0.2)}
    used = {int(e.get("layer")) for sig in brd.iter("signal") for e in sig if e.get("layer")}
    layers = layer_names(said.get("layerSetup"), used)
    plain = brd.find("plain") if brd.find("plain") is not None else []
    out = {"outline": outline([w for w in plain if w.tag == "wire" and w.get("layer") == "20"]), "thickness": 1.6, "layers": list(layers.values()),
           "holes": [[f(h, "x"), f(h, "y"), f(h, "drill")] for h in plain if h.tag == "hole"], "footprints": {}, "parts": {},
           "rules": {"clearance": mm(said.get("mdWireWire"), 0.15), "width": mm(said.get("msWidth"), 0.15), "edge": mm(said.get("mdCopperDimension"), 0.3),
                     "drill": mm(said.get("msDrill"), 0.3)}}
    packages = {(lib.get("name"), p.get("name")): p for lib in brd.iter("library") for p in lib.iter("package")}
    for e in brd.find("elements"):
        pkg = packages.get((e.get("library"), e.get("package")))
        if pkg is None:
            continue
        if e.get("package") not in out["footprints"]:
            out["footprints"][e.get("package")] = footprint(pkg, rules)
        rot, mirrored = turn(e.get("rot"))
        out["parts"][e.get("name")] = {"footprint": e.get("package"), "at": [f(e, "x"), f(e, "y")], **({"rot": rot} if rot else {}),
                                       **({"side": "bottom"} if mirrored else {}), **({"value": e.get("value")[:80]} if e.get("value") else {})}
    if not out["outline"]:
        raise ValueError(f"{Path(brd_path).name} has no outline (nothing on its Dimension layer, 20)")
    copper = {"nets": {}, "pours": [], "silk": {}}
    for sig in brd.iter("signal"):
        net = {"pads": [], "tracks": {}, "vias": []}
        for e in sig:
            if e.tag == "contactref" and e.get("element") in out["parts"]:
                net["pads"].append(f"{e.get('element')}.{e.get('pad')}")
            elif e.tag == "wire" and int(e.get("layer", 0)) in layers and f(e, "width") > 0:
                pts = chord(e)
                net["tracks"].setdefault(layers[int(e.get("layer"))], []).extend([*a, *b, f(e, "width")] for a, b in zip(pts, pts[1:]) if a != b)
            elif e.tag == "via":
                drill = f(e, "drill")
                net["vias"].append([f(e, "x"), f(e, "y"), drill, f(e, "diameter") or round(drill + 2 * max(rules["via_ring"], 0.25 * drill), 4)])
            elif e.tag == "polygon" and int(e.get("layer", 0)) in layers and e.get("pour", "solid") != "cutout":
                copper["pours"].append({"net": sig.get("name"), "layer": layers[int(e.get("layer"))], "outline": [[f(v, "x"), f(v, "y")] for v in e.findall("vertex")],
                                        "clearance": f(e, "isolate") or out["rules"]["clearance"]})
        copper["nets"][sig.get("name")] = net
    for e in plain:      # the board's own silk: lines and words (the parts' are their footprints')
        side = {"21": "top", "22": "bottom"}.get(e.get("layer"))
        if not side:
            continue
        s = copper["silk"].setdefault(side, {"lines": [], "text": []})
        if e.tag == "wire":
            pts = chord(e)
            s["lines"] += [[*a, *b, max(f(e, "width"), 0.1)] for a, b in zip(pts, pts[1:])]
        elif e.tag == "text" and (e.text or "").strip():
            words, size, rot = e.text.strip().splitlines()[0][:120], f(e, "size", 1.0), turn(e.get("rot"))[0]
            x, y = f(e, "x"), f(e, "y")
            if e.get("align", "bottom-left") != "center":      # Eagle anchors a text at its lower left corner: here, at its middle
                a, w = math.radians(rot), len(words) * size * 0.8
                dx, dy = (w / 2 if "left" in e.get("align", "bottom-left") else -w / 2 if "right" in e.get("align", "") else 0), (size / 2 if "bottom" in e.get("align", "bottom-left") else -size / 2 if "top" in e.get("align", "") else 0)
                x, y = round(x + dx * math.cos(a) - dy * math.sin(a), 4), round(y + dx * math.sin(a) + dy * math.cos(a), 4)
            s["text"].append([x, y, size, rot, words])
    out = clean_board(out)
    return out, clean_copper(copper, out)


NOTE = '''"""
{title}: brought in from Eagle ({files}).

{words}

Rules
- the board's pads are joined as the schematic says
- every net is routed, and no two nets come nearer than the board's rules allow
"""
from monet import pcb

{literals}


def build():
    """The board with its holes, and a plain block on every part (a Note's own body: pcb.build(BOARD, {{"U1": esp32.build}}))."""
    return pcb.build(BOARD)
'''


def note(sch: Path | None, brd: Path | None, title: str = "") -> str:
    """The source of a Note of an Eagle design: either file alone will do."""
    if not sch and not brd:
        raise ValueError("give a schematic (.sch), a board (.brd), or both")
    rows, words = [], []
    if sch:
        c = circuit(Path(sch))
        rows.append(notes.format_literal("CIRCUIT", c))
        words.append(f"The schematic: {len(c['parts'])} parts on {len(c.get('sheets') or [1])} sheet{'s' if len(c.get('sheets') or [1]) > 1 else ''}.")
    if brd:
        b, cu = board(Path(brd))
        xs, ys = [p[0] for p in b["outline"]], [p[1] for p in b["outline"]]
        rows += [notes.format_literal("BOARD", b), notes.format_literal("COPPER", cu)]
        words.append(f"The board: {max(xs) - min(xs):g} x {max(ys) - min(ys):g} mm, {len(b['layers'])} layers, {len(b['parts'])} parts.")
    else:
        rows.append('BOARD = {"outline": [[0, 0], [50, 0], [50, 30], [0, 30]], "thickness": 1.6, "layers": ["top", "bottom"]}')
    files = ", ".join(Path(p).name for p in (sch, brd) if p)
    return NOTE.format(title=title or Path(sch or brd).stem, files=files, words="\n".join(words), literals="\n\n".join(rows))


def main(argv=None):
    argv = list(sys.argv[1:] if argv is None else argv)
    files = [Path(a) for a in argv if a.lower().endswith((".sch", ".brd"))]
    outs = [a for a in argv if a.endswith(".py")]
    sch = next((p for p in files if p.suffix.lower() == ".sch"), None)
    brd = next((p for p in files if p.suffix.lower() == ".brd"), None)
    if not files:
        sys.exit(__doc__)
    source = note(sch, brd)
    if outs:
        Path(outs[0]).write_text(source, encoding="utf-8")
        print(f"{outs[0]}: {len(source) // 1000} kB")
    else:
        sys.stdout.write(source)


if __name__ == "__main__":
    main()
