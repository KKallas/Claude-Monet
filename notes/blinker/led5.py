"""
LED, 5 mm, through the board: the part that stands on the footprint LED5.

Drawn as it sits on a board: the footprint's origin at 0, z up from the copper, its two legs 2.54 mm apart
through the holes.

Rules
- legs 2.54 mm apart, thin enough for a 0.9 mm hole
- the dome is 5 mm across and stands 1 mm off the board
"""
from build123d import *

PARAMS = dict(dome=5.0, height=8.6, off=1.0, pitch=2.54, leg=0.5, below=2.5)


def build(p=PARAMS):
    r = p["dome"] / 2
    with BuildPart() as part:
        with Locations((0, 0, p["off"])):
            Cylinder(r + 0.4, 1.0, align=(Align.CENTER, Align.CENTER, Align.MIN))          # the rim
            Cylinder(r, p["height"] - p["off"] - r, align=(Align.CENTER, Align.CENTER, Align.MIN))
        with Locations((0, 0, p["height"] - r)):
            Sphere(r)
        with Locations((-p["pitch"] / 2, 0, -p["below"]), (p["pitch"] / 2, 0, -p["below"])):
            Box(p["leg"], p["leg"], p["below"] + p["off"] + 0.5, align=(Align.CENTER, Align.CENTER, Align.MIN))
    return part.part
