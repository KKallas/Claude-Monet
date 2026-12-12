"""The footprints Monet knows by name: the handful a school board or a small 2 or 4 layer board is made of.

A footprint is asked for by its name (`footprint("R0805")`, `footprint("SOIC14")`, `footprint("HDR2x5")`) and made here,
never drawn by hand: chip parts by their size (0402 0603 0805 1206, any letters in front), SOT23 and SOT23-5, SOIC and
DIP by their pin count, pin headers by rows x pins, and the through-hole parts of a breadboard kit (TO92, LED3, LED5,
AXIAL10, RADIAL5, RADIAL8, SW6). A board keeps its footprints in BOARD["footprints"], so one of its own, or one from
an Eagle board, stands beside these and wins over them.

`DEFAULTS` says what a device of the schematic goes on the board as when its part names no footprint, and which pad
each of its pins is (a transistor's B, C, E are pads 1, 3, 2 of a SOT23).
"""
import re

CHIPS = {      # size: (body x, y, z, pad x, y, pad middle from the part's middle)
    "0402": (1.0, 0.5, 0.35, 0.6, 0.6, 0.5),
    "0603": (1.6, 0.8, 0.45, 0.9, 0.95, 0.8),
    "0805": (2.0, 1.25, 0.5, 1.0, 1.4, 0.95),
    "1206": (3.2, 1.6, 0.55, 1.15, 1.8, 1.5),
}
THROUGH = {    # name: (pitch, drill, pad, body x, y, z)
    "LED3": (2.54, 0.9, 1.7, 3.0, 3.0, 5.3),
    "LED5": (2.54, 0.9, 1.7, 5.0, 5.0, 8.6),
    "AXIAL10": (10.16, 0.8, 1.6, 6.3, 2.4, 2.4),
    "RADIAL5": (2.0, 0.8, 1.4, 5.0, 5.0, 11.0),
    "RADIAL8": (3.5, 0.9, 1.7, 8.0, 8.0, 11.5),
}
DEFAULTS = {   # the schematic's device: (footprint, {pin: pad}); a pin not named goes to the pad of its own name
    "resistor": ("R0805", {}), "capacitor": ("C0805", {}), "inductor": ("L1206", {}),
    "diode": ("D0805", {"K": "1", "A": "2"}), "led": ("LED0805", {"K": "1", "A": "2"}), "zener": ("D0805", {"K": "1", "A": "2"}),
    "npn": ("SOT23", {"B": "1", "E": "2", "C": "3"}), "pnp": ("SOT23", {"B": "1", "E": "2", "C": "3"}),
    "nmos": ("SOT23", {"G": "1", "S": "2", "D": "3"}), "pmos": ("SOT23", {"G": "1", "S": "2", "D": "3"}),
    "pot": ("HDR1x3", {"A": "1", "W": "2", "B": "3"}),
    "switch": ("HDR1x2", {}), "button": ("SW6", {"1": ["1", "2"], "2": ["3", "4"]}),
}
EXAMPLES = ["R0603", "C0805", "LED0805", "SOT23", "SOT23-5", "SOIC8", "SOIC14", "DIP8", "DIP14", "HDR1x4", "HDR2x5",
            "TO92", "LED5", "AXIAL10", "RADIAL5", "SW6"]


def _box(x: float, y: float, w: float = 0.12) -> list:
    """The outline of a body, printed on the board."""
    a, b = round(x / 2 + 0.2, 3), round(y / 2 + 0.2, 3)
    return [[-a, -b, a, -b, w], [a, -b, a, b, w], [a, b, -a, b, w], [-a, b, -a, -b, w]]


def _made(pads: dict, body: tuple, silk: list | None = None) -> dict:
    ys = [p["at"][1] + p["size"][1] / 2 for p in pads.values()] + [body[1] / 2]
    return {"pads": pads, "silk": _box(body[0], body[1]) if silk is None else silk, "ref": [0, round(max(ys) + 1.0, 3), 0.9],
            "body": {"size": [round(v, 3) for v in body]}}


def _rows(n: int, pitch: float, apart: float, pad: dict, first: dict | None = None) -> dict:
    """Two rows of pins as a chip has them: 1 at the lower left, on to the right, back along the top."""
    half, out = n // 2, {}
    for i in range(n):
        k = i if i < half else n - 1 - i
        at = [round((k - (half - 1) / 2) * pitch, 4), round(-apart / 2 if i < half else apart / 2, 4)]
        out[str(i + 1)] = {"at": at, **(first if first and i == 0 else pad)}
    return out


def footprint(name: str) -> dict | None:
    """The footprint of this name, or None where Monet knows none such."""
    n = (name or "").upper().replace("_", "").replace(" ", "")
    m = re.match(r"^[A-Z]{0,4}?(0402|0603|0805|1206)$", n)
    if m:
        x, y, z, px, py, at = CHIPS[m.group(1)]
        return _made({"1": {"at": [-at, 0], "size": [px, py]}, "2": {"at": [at, 0], "size": [px, py]}}, (x, y, z), silk=[])
    if n in ("SOT23", "SOT233"):
        pad = {"size": [0.6, 1.0]}
        return _made({"1": {"at": [-0.95, -1.1], **pad}, "2": {"at": [0.95, -1.1], **pad}, "3": {"at": [0, 1.1], **pad}}, (2.9, 1.3, 1.0), silk=[])
    if n in ("SOT23-5", "SOT235"):
        pad = {"size": [0.6, 1.0]}
        return _made({"1": {"at": [-0.95, -1.3], **pad}, "2": {"at": [0, -1.3], **pad}, "3": {"at": [0.95, -1.3], **pad},
                      "4": {"at": [0.95, 1.3], **pad}, "5": {"at": [-0.95, 1.3], **pad}}, (2.9, 1.6, 1.1), silk=[])
    m = re.match(r"^(SOIC|SO)-?(\d{1,2})$", n)
    if m and int(m.group(2)) % 2 == 0 and 4 <= int(m.group(2)) <= 28:
        k = int(m.group(2))
        return _made(_rows(k, 1.27, 5.4, {"size": [0.6, 1.55]}), (k / 2 * 1.27 + 0.4, 3.9, 1.5), silk=[[-(k / 4 * 1.27 + 0.2), -1.2, -(k / 4 * 1.27 + 0.2), 1.2, 0.15]])
    m = re.match(r"^DIP-?(\d{1,2})$", n)
    if m and int(m.group(1)) % 2 == 0 and 4 <= int(m.group(1)) <= 40:
        k = int(m.group(1))
        return _made(_rows(k, 2.54, 7.62, {"size": [1.6, 1.6], "shape": "round", "drill": 0.8}, {"size": [1.6, 1.6], "drill": 0.8}), (k / 2 * 2.54, 6.4, 3.5))
    m = re.match(r"^(?:HDR|PIN|CONN)-?([12])X(\d{1,2})$", n)
    if m and 1 <= int(m.group(2)) <= 40:
        rows, k = int(m.group(1)), int(m.group(2))
        pads = {}
        for i in range(k * rows):      # one row: 1, 2, 3 along x; two rows: odd below, even above, as a ribbon cable counts
            col, row = (i, 0) if rows == 1 else (i // 2, i % 2)
            pads[str(i + 1)] = {"at": [round((col - (k - 1) / 2) * 2.54, 4), round((row - (rows - 1) / 2) * 2.54, 4)], "size": [1.7, 1.7], "drill": 1.0,
                                **({} if i == 0 else {"shape": "round"})}
        return _made(pads, (k * 2.54, rows * 2.54, 8.5))
    if n == "TO92":
        pad = {"size": [1.05, 1.5], "shape": "oval", "drill": 0.7}
        return _made({"1": {"at": [-1.27, 0], **pad}, "2": {"at": [0, 0], **pad}, "3": {"at": [1.27, 0], **pad}}, (4.6, 3.6, 4.5))
    if n in THROUGH:
        pitch, drill, pad, x, y, z = THROUGH[n]
        return _made({"1": {"at": [-pitch / 2, 0], "size": [pad, pad], "drill": drill}, "2": {"at": [pitch / 2, 0], "size": [pad, pad], "shape": "round", "drill": drill}}, (x, y, z))
    if n == "SW6":
        pad = {"size": [1.7, 1.7], "shape": "round", "drill": 1.0}
        return _made({"1": {"at": [-3.25, -2.25], **pad}, "2": {"at": [3.25, -2.25], **pad}, "3": {"at": [-3.25, 2.25], **pad}, "4": {"at": [3.25, 2.25], **pad}}, (6.0, 6.0, 4.3))
    return None
