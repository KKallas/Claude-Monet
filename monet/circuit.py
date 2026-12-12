"""The circuit of a Note: its CIRCUIT, a plain literal, read and never run.

    CIRCUIT = {
        "parts": {"R1": {"kind": "resistor", "value": "10k", "at": [10.16, 20.32], "rot": 90},
                  "U1": {"symbol": "ESP32", "value": "ESP32-WROOM-32UE", "at": [50.8, 30.48], "nets": {"EN": "EN"},
                         "pads": {"GND": ["1", "15", "38"]}}},
        "symbols": {"ESP32": {"pins": {"EN": {"at": [-12.7, 5.08], "rot": 0, "len": 2.54}}, "draw": [["rect", -10.16, -7.62, 10.16, 7.62]]}},
        "wires": [[0, 0, 10.16, 0]],            # x1, y1, x2, y2 and, past the first sheet, the sheet
        "labels": [{"net": "SDA", "at": [10.16, 0]}],
    }

Millimetres on a 2.54 grid, y up. A part is drawn by its `kind` (one of Monet's own devices, canvas/symbols.json:
resistor, capacitor, npn, opamp, nand, …, which the canvas can also simulate) or by a `symbol` of the circuit's own.

**The netlist is worked out, never written**: pins, wire ends and labels that touch are one net, and so is everything
that bears the same name (a label on a wire, `nets` of a part: pin -> name, a rail or a ground). A wire's end on the
middle of another wire joins it; two wires that only cross do not. The same rules, on the same file of devices, are in
canvas/circuit.js, and a test holds the two together (tests/netlist.json).

What is said of it (`facts`): its nets, the pins that are joined to nothing, the nets joined under two names (a
short). None of it needs a build.
"""
import json
import math
import re
from functools import lru_cache
from pathlib import Path

SYMBOLS = Path(__file__).resolve().parent.parent / "canvas" / "symbols.json"
REF_RE = re.compile(r"^[A-Za-z#][A-Za-z0-9_#$+\-]{0,23}$")       # R1, U12, #GND3
NAME_RE = re.compile(r"^[^\s\"'\\]{1,48}$")                        # a net, a pin, a symbol: +5V, EN, P$1, !RESET
MAX_PARTS, MAX_WIRES, MAX_SYMBOLS, MAX_DRAW, MAX_PINS = 2000, 20000, 400, 2000, 400
EPS = 0.011      # mm: what touches


@lru_cache(maxsize=1)
def library() -> dict:
    """Monet's own devices: {kind: {name, ref, value, pins, draw, sim}}."""
    return json.loads(SYMBOLS.read_text(encoding="utf-8"))["kinds"]


def _num(v, what: str) -> float:
    if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v) or abs(v) > 1e6:
        raise ValueError(f"{what} is a number (mm)")
    return round(float(v), 4)


def _xy(v, what: str) -> list:
    if not isinstance(v, (list, tuple)) or len(v) != 2:
        raise ValueError(f"{what} is [x, y] in mm")
    return [_num(v[0], what), _num(v[1], what)]


def _name(v, what: str) -> str:
    if not isinstance(v, str) or not NAME_RE.match(v):
        raise ValueError(f"{what} is a name of at most 48 characters without spaces or quotes, not {v!r}")
    return v


def _text(v, what: str, most: int = 200) -> str:
    if not isinstance(v, str) or len(v) > most or "\x00" in v:
        raise ValueError(f"{what} is a text of at most {most} characters")
    return v


def _sheet(v) -> int:
    if isinstance(v, bool) or not isinstance(v, int) or not 1 <= v <= 64:
        raise ValueError("a sheet is a whole number from 1")
    return v


DRAW = {"line": 4, "rect": 4, "circle": 3, "arc": 5}


def _draw(item, what: str):
    if not isinstance(item, (list, tuple)) or not item or not isinstance(item[0], str):
        raise ValueError(f"{what}: a drawing is a list: [\"line\", x1, y1, x2, y2] and the like")
    kind, rest = item[0], list(item[1:])
    if kind in DRAW:
        if len(rest) != DRAW[kind]:
            raise ValueError(f"{what}: {kind} takes {DRAW[kind]} numbers")
        return [kind, *(_num(v, what) for v in rest)]
    if kind in ("poly", "fill"):
        if len(rest) != 1 or not isinstance(rest[0], (list, tuple)) or len(rest[0]) < 4 or len(rest[0]) % 2 or len(rest[0]) > 400:
            raise ValueError(f"{what}: {kind} takes one list of x, y, x, y, …")
        return [kind, [_num(v, what) for v in rest[0]]]
    if kind == "text":
        if len(rest) not in (4, 5):
            raise ValueError(f"{what}: text takes x, y, the words, their height and, if not centred, l or r")
        out = ["text", _num(rest[0], what), _num(rest[1], what), _text(rest[2], what, 80), _num(rest[3], what)]
        if len(rest) == 5:
            if rest[4] not in ("l", "c", "r"):
                raise ValueError(f"{what}: a text is anchored l, c or r")
            out.append(rest[4])
        return out
    if kind == "when":
        if len(rest) != 2 or rest[0] not in ("open", "closed"):
            raise ValueError(f"{what}: when takes open or closed, and a drawing")
        return ["when", rest[0], _draw(rest[1], what)]
    raise ValueError(f"{what}: no drawing {kind!r}; there are line, rect, circle, arc, poly, fill, text")


def clean_symbol(name: str, sym) -> dict:
    if not isinstance(sym, dict):
        raise ValueError(f"symbol {name}: {{pins: {{name: {{at: [x, y], rot, len}}}}, draw: […]}}")
    pins = sym.get("pins") or {}
    if not isinstance(pins, dict) or len(pins) > MAX_PINS:
        raise ValueError(f"symbol {name}: pins is a dict of at most {MAX_PINS} pins")
    out = {"pins": {}, "draw": []}
    for pin, p in pins.items():
        _name(pin, f"symbol {name}: a pin")
        if not isinstance(p, dict):
            raise ValueError(f"symbol {name}, pin {pin}: {{at: [x, y], rot, len}}")
        q = {"at": _xy(p.get("at"), f"symbol {name}, pin {pin}: at")}
        if p.get("rot") not in (None, 0):
            if p["rot"] not in (90, 180, 270):
                raise ValueError(f"symbol {name}, pin {pin}: rot is 0, 90, 180 or 270 (which way the pin's line runs from its end)")
            q["rot"] = p["rot"]
        if p.get("len"):
            q["len"] = _num(p["len"], f"symbol {name}, pin {pin}: len")
        if p.get("show") is False:
            q["show"] = False
        out["pins"][pin] = q
    draw = sym.get("draw") or []
    if not isinstance(draw, (list, tuple)) or len(draw) > MAX_DRAW:
        raise ValueError(f"symbol {name}: draw is a list of at most {MAX_DRAW} drawings")
    out["draw"] = [_draw(d, f"symbol {name}") for d in draw]
    if sym.get("label") is not None:
        out["label"] = _xy(sym["label"], f"symbol {name}: label")
    return out


PART_KEYS = ("kind", "symbol", "value", "at", "rot", "mirror", "sheet", "nets", "pads", "footprint", "nc")
PARAMS = ("closed", "pos", "beta", "vt", "k", "vf", "vz", "rails", "gain", "volts", "color", "freq", "duty", "offset", "out")


def clean_part(ref: str, part, symbols: dict) -> dict:
    if not REF_RE.match(ref) or not isinstance(part, dict):
        raise ValueError(f"part {ref!r}: a reference such as R1 or U12, and {{kind or symbol, value, at: [x, y], rot}}")
    kind, symbol = part.get("kind"), part.get("symbol")
    if kind is not None and kind not in library() and kind != "part":
        raise ValueError(f"part {ref}: no device {kind!r}; there are {', '.join(library())}, and \"part\" for one that is only drawn (with a symbol of the circuit's own)")
    if symbol is not None and symbol not in symbols:
        raise ValueError(f"part {ref}: no symbol {symbol!r} in the circuit's symbols")
    if symbol is None and (kind is None or kind == "part"):
        raise ValueError(f"part {ref}: give it a kind (one of Monet's devices) or a symbol of the circuit's own")
    out = {}
    if kind:
        out["kind"] = kind
    if symbol:
        out["symbol"] = symbol
    if part.get("value") not in (None, ""):
        out["value"] = _text(str(part["value"]), f"part {ref}: value", 80)
    out["at"] = _xy(part.get("at", [0, 0]), f"part {ref}: at")
    rot = part.get("rot", 0)
    if rot not in (0, 90, 180, 270):
        raise ValueError(f"part {ref}: rot is 0, 90, 180 or 270")
    if rot:
        out["rot"] = rot
    if part.get("mirror"):
        out["mirror"] = True
    if part.get("sheet") not in (None, 1):
        out["sheet"] = _sheet(part["sheet"])
    pins = pins_of(out, symbols)
    for key, what in (("nets", "the net of a pin"), ("pads", "the pads of a pin")):
        got = part.get(key)
        if not got:
            continue
        if not isinstance(got, dict):
            raise ValueError(f"part {ref}: {key} is a dict, pin: {what}")
        clean = {}
        for pin, v in got.items():
            if pin not in pins:
                raise ValueError(f"part {ref}: {key} names the pin {pin!r}, and it has {', '.join(pins) or 'none'}")
            if key == "nets":
                clean[pin] = _name(v, f"part {ref}: the net of {pin}")
            else:
                vs = [v] if isinstance(v, str) else list(v) if isinstance(v, (list, tuple)) else None
                if not vs or len(vs) > 64:
                    raise ValueError(f"part {ref}: the pads of {pin} are a name or a list of names")
                clean[pin] = [_name(x, f"part {ref}: a pad of {pin}") for x in vs]
        out[key] = clean
    if part.get("footprint"):
        out["footprint"] = _name(part["footprint"], f"part {ref}: footprint")
    if part.get("nc"):
        if not isinstance(part["nc"], (list, tuple)) or any(p not in pins for p in part["nc"]):
            raise ValueError(f"part {ref}: nc lists pins of it that are meant to be joined to nothing")
        out["nc"] = list(part["nc"])
    for k in PARAMS:       # what the simulation is told of it: a switch closed, where a pot stands, an op-amp's rails
        v = part.get(k)
        if v is None:
            continue
        if k == "closed":
            out[k] = bool(v)
        elif k == "color":
            if not isinstance(v, str) or not re.match(r"^#[0-9a-fA-F]{6}$", v):
                raise ValueError(f"part {ref}: color is #rrggbb")
            out[k] = v
        elif k == "rails":
            if not isinstance(v, (list, tuple)) or len(v) != 2:
                raise ValueError(f"part {ref}: rails is [lowest, highest] in volts")
            out[k] = [_num(v[0], "rails"), _num(v[1], "rails")]
        elif k == "out":
            if not isinstance(v, dict) or any(p not in pins for p in v):
                raise ValueError(f"part {ref}: out is a dict, pin: the volts it drives (a regulator's output, say)")
            out[k] = {p: _num(x, f"part {ref}: out") for p, x in v.items()}
        else:
            out[k] = _num(v, f"part {ref}: {k}")
    unknown = set(part) - set(PART_KEYS) - set(PARAMS)
    if unknown:
        raise ValueError(f"part {ref}: it does not know {', '.join(sorted(map(str, unknown)))}")
    return out


def clean(circuit) -> dict:
    """A CIRCUIT as the canvas or an agent may write it. ValueError says what is wrong."""
    if circuit is None:
        return {}
    if not isinstance(circuit, dict):
        raise ValueError("CIRCUIT is a dict: {parts, symbols, wires, labels}")
    unknown = set(circuit) - {"parts", "symbols", "wires", "labels", "text", "sheets", "logic"}
    if unknown:
        raise ValueError(f"CIRCUIT does not know {', '.join(sorted(map(str, unknown)))}: it has parts, symbols, wires, labels, text, sheets, logic")
    symbols = circuit.get("symbols") or {}
    if not isinstance(symbols, dict) or len(symbols) > MAX_SYMBOLS:
        raise ValueError(f"symbols is a dict of at most {MAX_SYMBOLS} symbols")
    out = {"parts": {}, "symbols": {_name(k, "a symbol"): clean_symbol(k, v) for k, v in symbols.items()}, "wires": [], "labels": []}
    parts = circuit.get("parts") or {}
    if not isinstance(parts, dict) or len(parts) > MAX_PARTS:
        raise ValueError(f"parts is a dict of at most {MAX_PARTS} parts, by reference: {{\"R1\": {{…}}}}")
    for ref, part in parts.items():
        out["parts"][ref] = clean_part(ref, part, out["symbols"])
    wires = circuit.get("wires") or []
    if not isinstance(wires, (list, tuple)) or len(wires) > MAX_WIRES:
        raise ValueError(f"wires is a list of at most {MAX_WIRES} wires: [x1, y1, x2, y2]")
    for w in wires:
        if not isinstance(w, (list, tuple)) or len(w) not in (4, 5):
            raise ValueError("a wire is [x1, y1, x2, y2] and, past the first sheet, the sheet")
        row = [_num(v, "a wire") for v in w[:4]]
        if row[:2] == row[2:]:
            continue      # a wire of no length joins nothing
        if len(w) == 5 and w[4] != 1:
            row.append(_sheet(w[4]))
        out["wires"].append(row)
    labels = circuit.get("labels") or []
    if not isinstance(labels, (list, tuple)) or len(labels) > MAX_WIRES:
        raise ValueError("labels is a list: {net, at: [x, y]}")
    for lab in labels:
        if not isinstance(lab, dict):
            raise ValueError("a label is {net, at: [x, y]}")
        row = {"net": _name(lab.get("net"), "a label's net"), "at": _xy(lab.get("at"), "a label: at")}
        if lab.get("rot") in (90, 180, 270):
            row["rot"] = lab["rot"]
        if lab.get("sheet") not in (None, 1):
            row["sheet"] = _sheet(lab["sheet"])
        out["labels"].append(row)
    text = circuit.get("text") or []
    if text:
        if not isinstance(text, (list, tuple)) or len(text) > 2000:
            raise ValueError("text is a list: {at: [x, y], text, size}")
        out["text"] = []
        for t in text:
            if not isinstance(t, dict):
                raise ValueError("a text is {at: [x, y], text, size}")
            row = {"at": _xy(t.get("at"), "a text: at"), "text": _text(t.get("text"), "a text", 400)}
            if t.get("size"):
                row["size"] = _num(t["size"], "a text's size")
            if t.get("sheet") not in (None, 1):
                row["sheet"] = _sheet(t["sheet"])
            out["text"].append(row)
    sheets = circuit.get("sheets")
    if sheets:
        if not isinstance(sheets, (list, tuple)) or len(sheets) > 64:
            raise ValueError("sheets is a list of their names")
        out["sheets"] = [_text(s, "a sheet's name", 60) for s in sheets]
    if circuit.get("logic") is not None:
        out["logic"] = _num(circuit["logic"], "logic (the volts of a high level)")
    return out


# ---- where a pin is ------------------------------------------------------------------------------------------
def symbol_of(part: dict, symbols: dict) -> dict | None:
    """What a part is drawn by: a symbol of the circuit's own, else Monet's for its kind."""
    if part.get("symbol") in (symbols or {}):
        return symbols[part["symbol"]]
    return library().get(part.get("kind"))


def pins_of(part: dict, symbols: dict) -> dict:
    return (symbol_of(part, symbols) or {}).get("pins") or {}


def placed(part: dict, x: float, y: float) -> tuple:
    """A point of a part's symbol where the part puts it: mirrored (x turned over), then turned, then moved."""
    if part.get("mirror"):
        x = -x
    rot = part.get("rot", 0)
    if rot == 90:
        x, y = -y, x
    elif rot == 180:
        x, y = -x, -y
    elif rot == 270:
        x, y = y, -x
    at = part.get("at") or [0, 0]
    return (x + at[0], y + at[1])


def key(x: float, y: float) -> tuple:
    return (round(x * 100), round(y * 100))


def on_wire(px: int, py: int, w: tuple) -> bool:
    """Whether a point lies on a wire (its ends too). In hundredths of a millimetre, whole numbers."""
    x1, y1, x2, y2 = w
    if not (min(x1, x2) - 1 <= px <= max(x1, x2) + 1 and min(y1, y2) - 1 <= py <= max(y1, y2) + 1):
        return False
    cross = (x2 - x1) * (py - y1) - (y2 - y1) * (px - x1)
    return abs(cross) <= 1.1 * math.hypot(x2 - x1, y2 - y1)


class _Sets:
    def __init__(self):
        self.up = {}

    def find(self, a):
        self.up.setdefault(a, a)
        root = a
        while self.up[root] != root:
            root = self.up[root]
        while self.up[a] != root:
            self.up[a], a = root, self.up[a]
        return root

    def join(self, a, b):
        a, b = self.find(a), self.find(b)
        if a != b:
            self.up[b] = a


def rail_name(part: dict) -> str | None:
    """The net a rail or a ground names: GND, or the rail's value (+5V)."""
    if part.get("kind") == "ground":
        return "GND"
    if part.get("kind") == "rail":
        return str(part.get("value") or "+5V")
    return None


def netlist(circuit: dict) -> dict:
    """{"nets": {name: [pin ids]}, "pins": {pin id: net}, "shorts": [[a, b]], "single": [pin ids], "loose": [labels
    that touch nothing]}. A pin's id is "R1.1": its part and its name. A net nobody named goes by its first pin
    ("N$R1.1")."""
    symbols = circuit.get("symbols") or {}
    sets = _Sets()
    points = {}      # (sheet, x, y) -> True: everything that can touch
    pin_at, named = {}, []      # pin id -> its point; [(point or ("name", n), name)]
    for ref, part in (circuit.get("parts") or {}).items():
        sheet = part.get("sheet", 1)
        for pin, p in pins_of(part, symbols).items():
            x, y = placed(part, *p["at"])
            pt = (sheet, *key(x, y))
            pin_at[f"{ref}.{pin}"] = pt
            points[pt] = True
            sets.find(pt)
            name = (part.get("nets") or {}).get(pin) or rail_name(part)
            if name:
                named.append((pt, name))
    wires = {}
    for w in circuit.get("wires") or []:
        sheet = w[4] if len(w) > 4 else 1
        a, b = key(w[0], w[1]), key(w[2], w[3])
        wires.setdefault(sheet, []).append((*a, *b))
        pa, pb = (sheet, *a), (sheet, *b)
        points[pa] = points[pb] = True
        sets.join(pa, pb)
    loose = []
    for lab in circuit.get("labels") or []:
        pt = (lab.get("sheet", 1), *key(*lab["at"]))
        if pt not in points and not any(on_wire(pt[1], pt[2], w) for w in wires.get(pt[0], ())):
            loose.append(lab["net"])
            continue
        points[pt] = True
        named.append((pt, lab["net"]))
    for pt in list(points):      # an end, a pin or a label on a wire joins it
        for w in wires.get(pt[0], ()):
            if on_wire(pt[1], pt[2], w):
                sets.join(pt, (pt[0], w[0], w[1]))
    for pt, name in named:      # what bears the same name is one net
        sets.join(pt, ("name", name))
    names = {}
    for pt, name in named:
        names.setdefault(sets.find(pt), set()).add(name)
    groups = {}
    for pid, pt in pin_at.items():
        groups.setdefault(sets.find(pt), []).append(pid)
    nets, pins, single = {}, {}, []
    for root, ids in groups.items():
        ids.sort()
        got = sorted(names.get(root, ()))
        name = got[0] if got else f"N${ids[0]}"
        nets[name] = ids
        for pid in ids:
            pins[pid] = name
        if len(ids) == 1 and not got:
            single.append(ids[0])
    shorts = sorted(sorted(v) for v in names.values() if len(v) > 1)
    nc = {f"{ref}.{pin}" for ref, part in (circuit.get("parts") or {}).items() for pin in part.get("nc") or ()}
    return {"nets": dict(sorted(nets.items())), "pins": pins, "shorts": shorts,
            "single": sorted(p for p in single if p not in nc), "loose": sorted(set(loose))}


def board_nets(circuit: dict, net: dict | None = None) -> dict:
    """{pad id: net} for the pads of a board: every pin of every part with its pads (`pads` of the part: pin -> pad
    names; else the pad named as the pin). Rails, grounds, sources and probes are no parts of a board."""
    net = net or netlist(circuit)
    out = {}
    for ref, part in (circuit.get("parts") or {}).items():
        if part.get("kind") in ("rail", "ground", "probe", "input", "source", "sine", "square"):
            continue
        for pin in pins_of(part, circuit.get("symbols") or {}):
            for pad in (part.get("pads") or {}).get(pin) or [pin]:
                out[f"{ref}.{pad}"] = net["pins"].get(f"{ref}.{pin}")
    return out


def facts(circuit: dict) -> dict:
    """What is said of a circuit without running anything: its size, and what is wrong in it."""
    net = netlist(circuit)
    parts = circuit.get("parts") or {}
    real = [r for r, p in parts.items() if p.get("kind") not in ("rail", "ground", "probe")]
    problems = [f"{' and '.join(s)} are joined: one net under {len(s)} names" for s in net["shorts"]]
    problems += [f"the label {n} touches no wire and no pin" for n in net["loose"]]
    return {"parts": len(real), "nets": len(net["nets"]), "wires": len(circuit.get("wires") or []),
            "sheets": max([1, len(circuit.get("sheets") or [])] + [p.get("sheet", 1) for p in parts.values()]),
            "shorts": len(net["shorts"]), "single": net["single"], "problems": problems, "netlist": net["nets"]}


def measurements(facts_: dict | None) -> dict:
    """What a check can hold of a circuit: circuit.parts, circuit.nets, circuit.shorts, circuit.unconnected."""
    if not facts_:
        return {}
    return {"circuit.parts": facts_["parts"], "circuit.nets": facts_["nets"], "circuit.shorts": facts_["shorts"],
            "circuit.unconnected": len(facts_["single"])}
