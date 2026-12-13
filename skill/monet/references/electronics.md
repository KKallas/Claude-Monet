# Electronics: a circuit and its board in a Note

A Note can carry a schematic and a printed circuit board beside its shape, as three plain literals. The
server reads them and never runs them; the canvas draws them in two rooms, **Schematic** (the circuit
drawn, wired and run, as in Falstad's simulator) and **PCB** (the board in 3D, every copper layer at its
height in the stack, its parts on it).

| literal | what it is | changing it |
| --- | --- | --- |
| `CIRCUIT` | the schematic: parts, wires, labels | a fact: nothing waits for a build |
| `BOARD` | the outline, the stack, footprints, where each part is | a shape (`build()` reads it): build the Note again |
| `COPPER` | tracks, vias, pours and silk, by net | a fact: nothing waits for a build |

You read them with `electronics(project, note)` and write them with `write_electronics(project, note,
circuit=…, board=…, copper=…)`: each one whole, what you leave out stays as it is, and the rest of the Note
stays as written. What is wrong is said and nothing is written. From a shell: `python scripts/monet.py
electronics <project> <note>`. You can also write the literals into the Note's file yourself (Monet local
sends it): they must stay plain literals, no names, no calls.

Show the person what you did: `goto(project, note, room="schematic")` or `room="pcb"`, and `view()` for
a picture of that room as they see it.

## The netlist is worked out, never written

There is no list of nets in a Note. Monet works it out from the drawing, the same way on the server and
in the page:

- pins, wire ends and labels that **touch** are one net (a wire's end on the middle of another wire joins
  it; two wires that only cross do not);
- everything that bears the **same name** is one net: a label, a part's own `nets` (`{"pin": "NAME"}`, a pin
  joined by name with no wire drawn), a supply rail (its value: `+5V`) and every ground (`GND`);
- a net nobody named is `N$<its first pin>` (`N$R1.2`). A pin is `R1.2`: the part's reference, a dot, the
  pin's name.

`electronics()` answers under `facts.circuit`: `parts`, `nets`, `netlist` (every net with its pins), `single`
(pins joined to nothing: say so in `nc` on the part if that is meant), `shorts` (one net under two names)
and `problems`. Read it after every change, as you read a report.

## CIRCUIT

Millimetres on a 2.54 grid, y up. Angles are 0, 90, 180 or 270.

```python
CIRCUIT = {
    "parts": {
        "R1": {"kind": "resistor", "value": "10k", "at": [10.16, 27.94], "rot": 270, "footprint": "R0805"},
        "Q1": {"kind": "npn", "value": "BC547", "at": [12.7, 0], "mirror": True,
               "footprint": "TO92", "pads": {"C": ["1"], "B": ["2"], "E": ["3"]}},
        "U3": {"symbol": "THVD1450", "at": [50.8, 20.32], "nets": {"VCC": "+5V", "GND": "GND"}, "footprint": "SOIC8"},
        "V1": {"kind": "rail", "value": "+5V", "at": [38.1, 40.64]},
        "G1": {"kind": "ground", "at": [38.1, -12.7]},
    },
    "wires": [[10.16, 22.86, 10.16, 20.32]],            # x1, y1, x2, y2 (and the sheet, from the second on)
    "labels": [{"net": "A1", "at": [10.16, 21.59]}],     # on a wire or a pin
    "symbols": {"THVD1450": {"pins": {"VCC": {"at": [10.16, 2.54], "rot": 180, "len": 2.54}, …},
                             "draw": [["rect", -7.62, -5.08, 7.62, 5.08]]}},
    "text": [{"at": [0, 45], "text": "what this is", "size": 1.8}],
}
```

**Devices Monet knows** (`kind`; each can be run): `resistor capacitor inductor pot` · `diode led zener npn
pnp nmos pmos opamp` · `source sine square rail ground` · `switch button` · `and nand or nor xor not dff
input` · `probe`. Their pins: a resistor, capacitor, inductor and switch `1 2`; a pot `A B W`; diodes `A K`;
transistors `B C E`, FETs `G D S`; an op-amp `- + OUT`; sources `+ -`; gates `A B Y` (`not`: `A Y`); a
flip-flop `D CLK Q QN`; an input `Y`; a probe `A`. `canvas/symbols.json` (in the skill: `lib/canvas/`) is the
whole list with where each pin is.

**Values** are written as on a schematic: `10k`, `4k7`, `100n`, `10u`, `2.2m`; a source `5V`, a `sine`
`5V 1kHz`, a `square` `5V 1kHz 30%` (volts, hertz, how much of the time it is high); an LED its colour (`red`, `green`, `blue`: what it drops). More for the
simulation, where needed: `closed` (a switch), `pos` (a pot, 0…1), `rails` (an op-amp: `[-15, 15]`), `beta`,
`vt`, `vf`, `vz`, `freq`, `duty`, `offset`, and `out` (`{"OUT": 3.3}`: a chip's pin that holds a voltage, such
as a regulator's output).

**A chip Monet has no model of** is a part with a `symbol` of the circuit's own (`symbols`: its pins with
`at`, the way the pin points `rot` and its length `len`; `draw` is lines, rects, circles, arcs, polys and
texts). It is drawn and wired like any part and takes no part in a run: its pins float, unless `out` says
what one drives.

**For the board**: `footprint` names the part's footprint, and `pads` says which pad each pin is where
their names differ (`{"B": ["1"]}`; a pin may be several pads). Rails, grounds, sources, inputs and probes
are no parts of a board.

## BOARD and COPPER

Millimetres, seen from above, the board's underside at z = 0.

```python
BOARD = {
    "outline": [[0, 0], [46, 0], [46, 30], [0, 30]],
    "thickness": 1.6,
    "layers": ["top", "in1", "in2", "bottom"],           # the copper, from the top down (two layers: top, bottom)
    "gaps": [0.21, 1.065, 0.21],                         # what lies between them, if not the same everywhere
    "holes": [[3, 3, 3.2]],                              # x, y, diameter: through the board, no copper
    "footprints": {"R0805": {"pads": {"1": {"at": [-0.95, 0], "size": [1.0, 1.4]}, "2": {"at": [0.95, 0], "size": [1.0, 1.4]}},
                             "silk": [[-1.6, -0.9, 1.6, -0.9, 0.12]], "ref": [0, 1.7, 0.9], "body": {"size": [2.0, 1.25, 0.5]}}},
    "parts": {"R1": {"footprint": "R0805", "at": [6, 20.9], "rot": 270, "value": "10k"}},     # "side": "bottom" turns it over
    "rules": {"clearance": 0.2, "width": 0.25, "edge": 0.3, "drill": 0.3},
}
COPPER = {
    "nets": {"A1": {"pads": ["R1.2", "D1.1"],
                    "tracks": {"top": [[6, 15.84, 6, 10.27, 0.4]]},       # x1, y1, x2, y2, width
                    "vias": [[14, 10.5, 0.3, 0.6]]}},                     # x, y, drill, diameter
    "pours": [{"net": "GND", "layer": "bottom", "outline": [[0.5, 0.5], [45.5, 0.5], [45.5, 29.5], [0.5, 29.5]], "clearance": 0.3}],
    "silk": {"top": {"lines": [[x1, y1, x2, y2, width]], "text": [[23, 1.6, 1.2, 0, "REV A"]]}},     # x, y, height, turned, words
}
```

A pad is `{"at", "size", "shape": "rect" | "round" | "oval", "rot", "drill"}`; one with a `drill` goes
through every layer, one without lies on the side its part is on. A via joins every layer.

**Footprints Monet makes by name**, so you rarely write one: chip parts by size with any letters in front
(`R0603`, `C0805`, `LED0805`, `L1206`), `SOT23`, `SOT23-5`, `SOIC8`…`SOIC28`, `DIP8`…`DIP40`, pin headers
`HDR1x4`, `HDR2x5`, and through-hole `TO92`, `LED3`, `LED5`, `AXIAL10`, `RADIAL5`, `RADIAL8`, `SW6`. A board
keeps its footprints in `BOARD["footprints"]`; one you write there wins.

**`board_from_schematic(project, note)`** brings the circuit onto the board: every part that is not on it
yet is put beside the outline (with its device's usual footprint where it names none: a resistor `R0805`, a
transistor `SOT23` with its pins on the right pads; a gate has none, name one), and the nets' pads in
`COPPER` are written again from the netlist. Nothing on the board is moved or removed. Then place the
parts (their `at`, `rot`, `side` in `BOARD`) and route (`tracks` and `vias` in `COPPER`), or leave either to
the person: in the PCB room they drag parts and draw tracks.

`electronics()` answers under `facts.board`, from the literals alone:

- `unrouted`: connections still missing, and `pieces`: for each net not joined by copper, its pads in the
  groups that are (pads, tracks and vias that touch on a layer are joined; a via or a drilled pad joins the
  layers; a pour joins what of its net lies inside it);
- `clearance_mm`: the smallest gap between two nets on one layer, `clearance_broken` and `broken`: where it
  is less than `rules.clearance` (the layer, the two nets, the place);
- `differs`: where the board's pads are joined otherwise than the schematic says (by which pads go
  together, whatever the nets are called on either side);
- `size`, `layers`, `stack` (each layer's height), `tracks`, `track_mm`, `vias`, `width_min`, `drill_min`.

Route until `unrouted` is 0, `clearance_broken` is 0 and `differs` is empty. A track that only comes near
a pad does not join it: end it on the pad's middle.

## The shape: the board with its parts on it

`build()` makes the board as a solid, and a body on every part, each named by its reference:

```python
from monet import pcb
import led5, to92                      # Notes of this project: a part drawn as it sits on a board

def build():
    return pcb.build(BOARD, bodies={"LED5": led5.build, "TO92": to92.build, "U1": esp32.build})
```

`bodies` is by footprint or by reference: a shape, or a function that makes one, drawn with the
footprint's origin at 0, z up from the copper (legs may go down through the holes). Where there is none,
the part is a plain block of its footprint's `body` (`{"size": [x, y, z]}`). So the board is an assembly
like any other: it can be placed in a housing, checked for fit, weighed and shown.

Design a part's body as a Note of its own when its shape matters (a connector that must reach a cut-out,
a tall capacitor under a lid); leave the rest as blocks.

In the PCB room a part left as a block is not drawn as one: the page works its package out from the
footprint (two pads under a low body: a chip between metal caps; pads outside the body: bent legs;
drilled pads: pins, or wires bent down into the holes) and solders every part to its pads. That is a
picture only: the build, its mass and its fit are still the block's. So give a footprint a `body` whose
size is the part's own (not its pads' box), and the picture is right. The metal and the solder are
Monet's materials `copper` and `solder`; a project's own material of either name (`materials/copper/shader.glsl`)
is drawn in its place.

## Checks

What a check can hold (`add_check`): `circuit.parts`, `circuit.nets`, `circuit.shorts`,
`circuit.unconnected` · `pcb.unrouted`, `pcb.differs`, `pcb.clearance_mm`, `pcb.clearance_broken`,
`pcb.width_min`, `pcb.drill_min`, `pcb.layers`, `pcb.parts`, `pcb.vias`, `pcb.track_mm`. When a Note's rules
say "every net is routed" or "no track under 0.2 mm", propose the check (`pcb.unrouted` equals 0,
`pcb.width_min` min 0.2). As everywhere: you add checks, the person changes and removes them.

## A design made elsewhere

`python scripts/monet.py eagle design.sch design.brd note.py` writes a Note from an Eagle (or Fusion
Electronics) schematic and board: its symbols, wires and nets as `CIRCUIT`, its packages, placement,
tracks, vias and pours as `BOARD` and `COPPER`. It runs on the person's computer and needs no link. Either
file alone will do. Then `electronics()` says whether the board is joined as the schematic says.

## What is not there

No autorouter and no thermal reliefs; a pour's islands are not looked for. The simulation is for
understanding a circuit (a divider, an amplifier, a flip-flop, an oscillator), not for signing one off: it
uses simple models and backward Euler, which damps anything that rings. No Gerber export yet.
