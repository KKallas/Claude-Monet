"""
Blinker: two LEDs that take turns, on a board of its own. The school circuit: an astable multivibrator of two
transistors, each switching the other off through its capacitor.

Its circuit is run in the Schematic room, its board is looked at layer by layer in the PCB room, and build() makes
the board with its parts on it: each part a Note of this project (led5, resistor_axial, cap_radial, to92), put on
every footprint of its kind.

Rules
- the board's pads are joined as the schematic says, every net by copper
- no two nets nearer than 0.2 mm
- the board fits in a 50 x 30 mm box, its two fixing holes 40 mm apart
"""
from monet import pcb

import cap_radial
import led5
import resistor_axial
import to92

CIRCUIT = {
    "parts": {
        "R1": {"kind": "resistor", "value": "1k", "at": [10.16, 27.94], "rot": 270, "footprint": "AXIAL10"},
        "R2": {"kind": "resistor", "value": "47k", "at": [27.94, 27.94], "rot": 270, "footprint": "AXIAL10"},
        "R3": {"kind": "resistor", "value": "68k", "at": [48.26, 27.94], "rot": 270, "footprint": "AXIAL10"},
        "R4": {"kind": "resistor", "value": "1k", "at": [66.04, 27.94], "rot": 270, "footprint": "AXIAL10"},
        "D1": {"kind": "led", "value": "red", "at": [10.16, 15.24], "rot": 270, "pads": {"A": ["1"], "K": ["2"]}, "footprint": "LED5"},
        "D2": {"kind": "led", "value": "green", "at": [66.04, 15.24], "rot": 270, "pads": {"A": ["1"], "K": ["2"]}, "footprint": "LED5"},
        "C1": {"kind": "capacitor", "value": "10u", "at": [20.32, 7.62], "footprint": "RADIAL5"},
        "C2": {"kind": "capacitor", "value": "10u", "at": [55.88, 7.62], "rot": 180, "footprint": "RADIAL5"},
        "Q1": {"kind": "npn", "value": "BC547", "at": [12.7, 0.0], "mirror": True, "pads": {"C": ["1"], "B": ["2"], "E": ["3"]}, "footprint": "TO92"},
        "Q2": {"kind": "npn", "value": "BC547", "at": [63.5, 0.0], "pads": {"C": ["1"], "B": ["2"], "E": ["3"]}, "footprint": "TO92"},
        "J1": {"symbol": "HDR2", "value": "5 V in", "at": [78.74, 22.86], "nets": {"1": "+5V", "2": "GND"}, "footprint": "HDR1x2"},
        "V1": {"kind": "rail", "value": "+5V", "at": [38.1, 40.64]},
        "G1": {"kind": "ground", "at": [38.1, -12.7]},
        "P1": {"kind": "probe", "at": [5.08, 7.62]},
        "P2": {"kind": "probe", "at": [71.12, 7.62]},
    },
    "symbols": {
        "HDR2": {
            "pins": {"1": {"at": [0.0, 2.54], "len": 2.54}, "2": {"at": [0.0, 0.0], "len": 2.54}},
            "draw": [["rect", 2.54, -2.54, 7.62, 5.08]],
            "label": [2.54, 6.6],
        },
    },
    "wires": [
        [10.16, 35.56, 66.04, 35.56],
        [38.1, 40.64, 38.1, 35.56],
        [10.16, 33.02, 10.16, 35.56],
        [27.94, 33.02, 27.94, 35.56],
        [48.26, 33.02, 48.26, 35.56],
        [66.04, 33.02, 66.04, 35.56],
        [10.16, 22.86, 10.16, 20.32],
        [66.04, 22.86, 66.04, 20.32],
        [10.16, 10.16, 10.16, 5.08],
        [10.16, 7.62, 17.78, 7.62],
        [5.08, 7.62, 10.16, 7.62],
        [66.04, 10.16, 66.04, 5.08],
        [66.04, 7.62, 58.42, 7.62],
        [66.04, 7.62, 71.12, 7.62],
        [27.94, 22.86, 27.94, 7.62],
        [22.86, 7.62, 27.94, 7.62],
        [27.94, 7.62, 27.94, 2.54],
        [27.94, 2.54, 53.34, 2.54],
        [53.34, 2.54, 53.34, 0.0],
        [53.34, 0.0, 58.42, 0.0],
        [48.26, 22.86, 48.26, 7.62],
        [53.34, 7.62, 48.26, 7.62],
        [48.26, 7.62, 48.26, 5.08],
        [48.26, 5.08, 22.86, 5.08],
        [22.86, 5.08, 22.86, 0.0],
        [22.86, 0.0, 17.78, 0.0],
        [10.16, -5.08, 10.16, -10.16],
        [66.04, -5.08, 66.04, -10.16],
        [10.16, -10.16, 66.04, -10.16],
        [38.1, -10.16, 38.1, -12.7],
    ],
    "labels": [
        {"net": "A1", "at": [10.16, 21.59]},
        {"net": "A2", "at": [66.04, 21.59]},
        {"net": "C1", "at": [12.7, 7.62]},
        {"net": "C2", "at": [60.96, 7.62]},
        {"net": "B1", "at": [35.56, 5.08]},
        {"net": "B2", "at": [38.1, 2.54]},
    ],
    "text": [
        {"at": [-2.54, 46.99], "text": "Two transistors take turns: each switches the other off through its capacitor.", "size": 1.8},
        {
            "at": [-2.54, 44.704],
            "text": "Press Run. A LED is on while the other transistor waits for its capacitor to fill through 47k or 68k.",
            "size": 1.8,
        },
    ],
}

BOARD = {
    "outline": [[0.0, 0.0], [46.0, 0.0], [46.0, 30.0], [0.0, 30.0]],
    "thickness": 1.6,
    "layers": ["top", "bottom"],
    "holes": [[3.0, 3.0, 3.2], [43.0, 3.0, 3.2]],
    "footprints": {
        "AXIAL10": {
            "pads": {
                "1": {"at": [-5.08, 0.0], "size": [1.6, 1.6], "drill": 0.8},
                "2": {"at": [5.08, 0.0], "size": [1.6, 1.6], "shape": "round", "drill": 0.8},
            },
            "silk": [[-3.35, -1.4, 3.35, -1.4, 0.12], [3.35, -1.4, 3.35, 1.4, 0.12], [3.35, 1.4, -3.35, 1.4, 0.12], [-3.35, 1.4, -3.35, -1.4, 0.12]],
            "ref": [0.0, 2.2, 0.9],
            "body": {"size": [6.3, 2.4, 2.4]},
        },
        "LED5": {
            "pads": {
                "1": {"at": [-1.27, 0.0], "size": [1.7, 1.7], "drill": 0.9},
                "2": {"at": [1.27, 0.0], "size": [1.7, 1.7], "shape": "round", "drill": 0.9},
            },
            "silk": [[-2.7, -2.7, 2.7, -2.7, 0.12], [2.7, -2.7, 2.7, 2.7, 0.12], [2.7, 2.7, -2.7, 2.7, 0.12], [-2.7, 2.7, -2.7, -2.7, 0.12]],
            "ref": [0.0, 3.5, 0.9],
            "body": {"size": [5.0, 5.0, 8.6]},
        },
        "RADIAL5": {
            "pads": {"1": {"at": [-1.0, 0.0], "size": [1.4, 1.4], "drill": 0.8}, "2": {"at": [1.0, 0.0], "size": [1.4, 1.4], "shape": "round", "drill": 0.8}},
            "silk": [[-2.7, -2.7, 2.7, -2.7, 0.12], [2.7, -2.7, 2.7, 2.7, 0.12], [2.7, 2.7, -2.7, 2.7, 0.12], [-2.7, 2.7, -2.7, -2.7, 0.12]],
            "ref": [0.0, 3.5, 0.9],
            "body": {"size": [5.0, 5.0, 11.0]},
        },
        "TO92": {
            "pads": {
                "1": {"at": [-1.27, 0.0], "size": [1.05, 1.5], "shape": "oval", "drill": 0.7},
                "2": {"at": [0.0, 0.0], "size": [1.05, 1.5], "shape": "oval", "drill": 0.7},
                "3": {"at": [1.27, 0.0], "size": [1.05, 1.5], "shape": "oval", "drill": 0.7},
            },
            "silk": [[-2.5, -2.0, 2.5, -2.0, 0.12], [2.5, -2.0, 2.5, 2.0, 0.12], [2.5, 2.0, -2.5, 2.0, 0.12], [-2.5, 2.0, -2.5, -2.0, 0.12]],
            "ref": [0.0, 2.8, 0.9],
            "body": {"size": [4.6, 3.6, 4.5]},
        },
        "HDR1x2": {
            "pads": {
                "1": {"at": [-1.27, 0.0], "size": [1.7, 1.7], "drill": 1.0},
                "2": {"at": [1.27, 0.0], "size": [1.7, 1.7], "shape": "round", "drill": 1.0},
            },
            "silk": [[-2.74, -1.47, 2.74, -1.47, 0.12], [2.74, -1.47, 2.74, 1.47, 0.12], [2.74, 1.47, -2.74, 1.47, 0.12], [-2.74, 1.47, -2.74, -1.47, 0.12]],
            "ref": [0.0, 2.27, 0.9],
            "body": {"size": [5.08, 2.54, 8.5]},
        },
    },
    "parts": {
        "R1": {"footprint": "AXIAL10", "at": [6.0, 20.92], "rot": 270.0, "value": "1k"},
        "R3": {"footprint": "AXIAL10", "at": [16.0, 20.92], "rot": 270.0, "value": "68k"},
        "R2": {"footprint": "AXIAL10", "at": [30.0, 20.92], "rot": 270.0, "value": "47k"},
        "R4": {"footprint": "AXIAL10", "at": [40.0, 20.92], "rot": 270.0, "value": "1k"},
        "D1": {"footprint": "LED5", "at": [6.0, 9.0], "rot": 270.0, "value": "red"},
        "D2": {"footprint": "LED5", "at": [40.0, 9.0], "rot": 270.0, "value": "green"},
        "Q1": {"footprint": "TO92", "at": [14.0, 8.0], "value": "BC547"},
        "Q2": {"footprint": "TO92", "at": [32.0, 8.0], "rot": 180.0, "value": "BC547"},
        "C1": {"footprint": "RADIAL5", "at": [20.0, 13.0], "value": "10u"},
        "C2": {"footprint": "RADIAL5", "at": [26.0, 13.0], "rot": 180.0, "value": "10u"},
        "J1": {"footprint": "HDR1x2", "at": [23.0, 24.73], "rot": 270.0, "value": "5 V in"},
    },
    "rules": {"clearance": 0.2, "width": 0.4, "edge": 0.3, "drill": 0.6},
}

COPPER = {
    "nets": {
        "+5V": {
            "pads": ["R1.1", "R2.1", "R3.1", "R4.1", "J1.1"],
            "tracks": {"top": [[6.0, 26.0, 16.0, 26.0, 0.4], [16.0, 26.0, 23.0, 26.0, 0.4], [23.0, 26.0, 30.0, 26.0, 0.4], [30.0, 26.0, 40.0, 26.0, 0.4]]},
        },
        "A1": {"pads": ["R1.2", "D1.1"], "tracks": {"top": [[6.0, 15.84, 6.0, 10.27, 0.4]]}},
        "B2": {
            "pads": ["R2.2", "C1.2", "Q2.2"],
            "tracks": {
                "top": [
                    [32.0, 8.0, 32.0, 13.84, 0.4],
                    [32.0, 13.84, 30.0, 15.84, 0.4],
                    [21.0, 13.0, 21.0, 16.5, 0.4],
                    [21.0, 16.5, 29.34, 16.5, 0.4],
                    [29.34, 16.5, 30.0, 15.84, 0.4],
                ],
            },
        },
        "B1": {
            "pads": ["R3.2", "C2.2", "Q1.2"],
            "tracks": {
                "top": [[14.0, 8.0, 14.0, 13.84, 0.4], [14.0, 13.84, 16.0, 15.84, 0.4]],
                "bottom": [[25.0, 13.0, 25.0, 10.5, 0.4], [25.0, 10.5, 14.0, 10.5, 0.4], [14.0, 10.5, 14.0, 8.0, 0.4]],
            },
        },
        "A2": {"pads": ["R4.2", "D2.1"], "tracks": {"top": [[40.0, 15.84, 40.0, 10.27, 0.4]]}},
        "C1": {
            "pads": ["D1.2", "C1.1", "Q1.1"],
            "tracks": {
                "top": [
                    [6.0, 7.73, 12.46, 7.73, 0.4],
                    [12.46, 7.73, 12.73, 8.0, 0.4],
                    [12.73, 8.0, 12.73, 5.0, 0.4],
                    [12.73, 5.0, 19.0, 5.0, 0.4],
                    [19.0, 5.0, 19.0, 13.0, 0.4],
                ],
            },
        },
        "C2": {
            "pads": ["D2.2", "C2.1", "Q2.1"],
            "tracks": {
                "top": [
                    [40.0, 7.73, 33.54, 7.73, 0.4],
                    [33.54, 7.73, 33.27, 8.0, 0.4],
                    [33.27, 8.0, 33.27, 5.0, 0.4],
                    [33.27, 5.0, 27.0, 5.0, 0.4],
                    [27.0, 5.0, 27.0, 13.0, 0.4],
                ],
            },
        },
        "GND": {"pads": ["Q1.3", "Q2.3", "J1.2"]},
    },
    "pours": [{"net": "GND", "layer": "bottom", "outline": [[0.5, 0.5], [45.5, 0.5], [45.5, 29.5], [0.5, 29.5]], "clearance": 0.3}],
    "silk": {"top": {"text": [[23.0, 1.6, 1.2, 0.0, "MONET BLINKER"], [26.2, 26.4, 0.9, 0.0, "+5V"], [26.2, 23.4, 0.9, 0.0, "GND"]]}},
}


def build():
    """The board with its holes, and on every footprint the part another Note draws (the header: a plain block)."""
    return pcb.build(BOARD, bodies={"LED5": led5.build, "AXIAL10": resistor_axial.build, "RADIAL5": cap_radial.build, "TO92": to92.build})
