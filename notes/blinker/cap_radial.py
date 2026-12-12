"""
Electrolytic capacitor, 5 mm across, standing on the board: the part that stands on the footprint RADIAL5.

Drawn as it sits on a board: the footprint's origin at 0, z up from the copper, its two legs 2 mm apart.

Rules
- legs 2 mm apart, 0.5 mm thick
- the can is 5 mm across and 11 mm tall
"""
from build123d import *

PARAMS = dict(across=5.0, height=11.0, pitch=2.0, leg=0.5, below=2.5)


def build(p=PARAMS):
    with BuildPart() as part:
        Cylinder(p["across"] / 2, p["height"], align=(Align.CENTER, Align.CENTER, Align.MIN))
        with Locations((-p["pitch"] / 2, 0, -p["below"]), (p["pitch"] / 2, 0, -p["below"])):
            Cylinder(p["leg"] / 2, p["below"] + 0.5, align=(Align.CENTER, Align.CENTER, Align.MIN))
    return part.part
