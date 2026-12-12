"""
Transistor in a TO-92 case (BC547 and its kin): the part that stands on the footprint TO92.

Drawn as it sits on a board: the footprint's origin at 0, z up from the copper, its three legs 1.27 mm apart
along X, the flat face to -Y.

Rules
- three legs 1.27 mm apart, thin enough for a 0.7 mm hole
- the case is 4.6 mm across with one flat face, and stands 2 mm off the board
"""
from build123d import *

PARAMS = dict(across=4.6, height=4.5, off=2.0, pitch=1.27, leg=0.45, below=2.5, flat=1.3)


def build(p=PARAMS):
    r = p["across"] / 2
    with BuildPart() as part:
        with Locations((0, 0, p["off"])):
            Cylinder(r, p["height"], align=(Align.CENTER, Align.CENTER, Align.MIN))
            with Locations((0, -r - p["flat"], 0)):                                        # the flat face: what lies beyond it is cut off
                Box(p["across"] + 1, 2 * r, p["height"], align=(Align.CENTER, Align.CENTER, Align.MIN), mode=Mode.SUBTRACT)
        with Locations(*[(i * p["pitch"], 0, -p["below"]) for i in (-1, 0, 1)]):
            Box(p["leg"], p["leg"], p["below"] + p["off"] + 0.5, align=(Align.CENTER, Align.CENTER, Align.MIN))
    return part.part
