"""
Resistor, axial, 0.25 W, lying on the board: the part that stands on the footprint AXIAL10.

Drawn as it sits on a board: the footprint's origin at 0, z up from the copper, its wires bent down 10.16 mm apart.

Rules
- wires 10.16 mm apart, 0.6 mm thick
- the body is 6.3 mm long and 2.4 mm across, and lies on the board
"""
from build123d import *

PARAMS = dict(length=6.3, across=2.4, pitch=10.16, wire=0.6, below=2.5)


def build(p=PARAMS):
    r, h = p["across"] / 2, p["across"] / 2
    with BuildPart() as part:
        with Locations((0, 0, h)):
            Cylinder(r, p["length"], rotation=(0, 90, 0))                                  # the body, along X
            Cylinder(p["wire"] / 2, p["pitch"], rotation=(0, 90, 0))                       # the wire through it
        with Locations((-p["pitch"] / 2, 0, -p["below"]), (p["pitch"] / 2, 0, -p["below"])):
            Cylinder(p["wire"] / 2, p["below"] + h, align=(Align.CENTER, Align.CENTER, Align.MIN))
    return part.part
