"""Electronics: a Note's CIRCUIT, BOARD and COPPER. The netlist is worked out (never written) by the same rules here and
in the canvas; a board is checked without a kernel (what is not routed, the clearance, whether it is joined as the
schematic says); an Eagle design comes in as a Note; the blinker template is the whole of it in small."""
import json
import shutil
import subprocess
from pathlib import Path

import pytest

from monet import circuit as circuits, eagle, footprints, note as notes, pcb
from monet.app import ROOT
from monet.workspace import Problem

CASES = json.loads((ROOT / "tests/netlist.json").read_text())
NODE = ROOT.parent / "Le-ArtNet-Converter/hardware/node-8port-eth/eagle"      # the Adam Lights node, where its repository lies beside this one


@pytest.mark.parametrize("name", list(CASES))
def test_the_netlist_is_what_the_canvas_reads(name):
    """tests/netlist.json is read by tests/circuit.test.mjs too: one circuit, one netlist, in Python and in the page."""
    case = CASES[name]
    c = circuits.clean(case["circuit"])
    net = circuits.netlist(c)
    assert net["nets"] == case["nets"]
    assert [net["shorts"], net["single"], net["loose"]] == [case["shorts"], case["single"], case["loose"]]
    assert circuits.board_nets(c) == case["board"]


def test_the_canvas_reads_and_runs_circuits():
    node = shutil.which("node")
    if not node:
        pytest.skip("node is not installed")
    for name in ("circuit.test.mjs", "sim.test.mjs", "packages.test.mjs"):
        done = subprocess.run([node, "--test", str(ROOT / "tests" / name)], capture_output=True, text=True, timeout=180)
        assert done.returncode == 0, done.stdout[-3000:] + done.stderr[-2000:]


def test_a_circuit_is_checked_as_it_is_taken():
    ok = {"parts": {"R1": {"kind": "resistor", "at": [0, 0]}}, "wires": [], "labels": []}
    assert circuits.clean(ok)["parts"]["R1"] == {"kind": "resistor", "at": [0.0, 0.0]}
    for wrong in ({"parts": {"R1": {"kind": "flux_capacitor", "at": [0, 0]}}},      # no such device
                  {"parts": {"R1": {"kind": "resistor", "at": [0, 0], "rot": 45}}},      # turned by quarters only
                  {"parts": {"R1": {"kind": "resistor", "at": [0, 0], "nets": {"9": "A"}}}},      # a pin it does not have
                  {"parts": {"R1": {"kind": "resistor", "at": [0, 0], "run": "import os"}}},      # nothing it does not know
                  {"parts": {"R 1": {"kind": "resistor", "at": [0, 0]}}}):
        with pytest.raises(ValueError):
            circuits.clean(wrong)


BOARD = {"outline": [[0, 0], [30, 0], [30, 20], [0, 20]], "thickness": 1.6, "layers": ["top", "in1", "in2", "bottom"], "gaps": [0.2, 1.2, 0.2],
         "footprints": {"R0805": footprints.footprint("R0805")},
         "parts": {"R1": {"footprint": "R0805", "at": [8, 10]}, "R2": {"footprint": "R0805", "at": [20, 10]}},
         "rules": {"clearance": 0.2, "width": 0.25}}
JOINED = {"R1.1": "IN", "R1.2": "MID", "R2.1": "MID", "R2.2": "GND"}


def copper(**nets):
    return {"nets": {"MID": {"pads": ["R1.2", "R2.1"]}, **nets}}


def test_a_board_knows_its_stack_and_what_is_not_routed():
    board = pcb.clean_board(BOARD)
    assert pcb.stack(board) == {"top": 1.6, "in1": 1.4, "in2": 0.2, "bottom": 0.0}      # 0.2 + 1.2 + 0.2 of 1.6 mm
    f = pcb.facts(board, pcb.clean_copper(copper(), board), JOINED)
    assert f["layers"] == 4 and f["parts"] == 2 and f["pads"] == 4 and f["size"] == [30, 20, 1.6]
    assert f["unrouted"] == 1 and f["pieces"] == {"MID": [["R1.2"], ["R2.1"]]} and f["differs"] == []
    track = [[8.95, 10, 19.05, 10, 0.25]]
    routed = pcb.facts(board, pcb.clean_copper(copper(MID={"pads": ["R1.2", "R2.1"], "tracks": {"top": track}}), board), JOINED)
    assert routed["unrouted"] == 0 and routed["track_mm"] == 10.1 and routed["width_min"] == 0.25
    # a track on a layer between does not reach pads that lie on the top; two vias take it down and up again
    inner = {"pads": ["R1.2", "R2.1"], "tracks": {"in1": track}}
    assert pcb.facts(board, pcb.clean_copper(copper(MID=inner), board), JOINED)["unrouted"] == 1
    inner["vias"] = [[8.95, 10, 0.3, 0.6], [19.05, 10, 0.3, 0.6]]
    assert pcb.facts(board, pcb.clean_copper(copper(MID=inner), board), JOINED)["unrouted"] == 0
    # a pour joins what of its net lies in it
    pour = {"nets": {"MID": {"pads": ["R1.2", "R2.1"]}}, "pours": [{"net": "MID", "layer": "top", "outline": [[1, 1], [29, 1], [29, 19], [1, 19]]}]}
    assert pcb.facts(board, pcb.clean_copper(pour, board), JOINED)["unrouted"] == 0


def test_a_board_knows_its_clearance_and_whether_it_is_as_drawn():
    board = pcb.clean_board(BOARD)
    mid = {"pads": ["R1.2", "R2.1"], "tracks": {"top": [[8.95, 10, 19.05, 10, 0.25]]}}
    near = pcb.facts(board, pcb.clean_copper(copper(MID=mid, GND={"pads": ["R2.2"], "tracks": {"top": [[12, 10.3, 16, 10.3, 0.25]]}}), board), JOINED)
    assert near["clearance_mm"] == pytest.approx(0.05) and near["clearance_broken"] == 1
    assert near["broken"][0]["layer"] == "top" and {near["broken"][0]["a"], near["broken"][0]["b"]} == {"MID", "GND"}
    apart = pcb.facts(board, pcb.clean_copper(copper(MID=mid, GND={"pads": ["R2.2"], "tracks": {"bottom": [[12, 10.3, 16, 10.3, 0.25]]}}), board), JOINED)
    assert apart["clearance_broken"] == 0      # another layer is another matter
    # joined otherwise than the schematic says: by which pads go together, whatever the nets are called
    other = pcb.facts(board, pcb.clean_copper({"nets": {"X": {"pads": ["R1.2", "R2.2"]}}}, board), JOINED)
    assert any("MID" in w for w in other["differs"]) and any(w.startswith("X: one net on the board") for w in other["differs"])
    renamed = pcb.facts(board, pcb.clean_copper({"nets": {"N$7": {"pads": ["R1.2", "R2.1"]}}}, board), JOINED)
    assert renamed["differs"] == []
    assert pcb.measurements(near) == {"pcb.unrouted": 0, "pcb.clearance_mm": pytest.approx(0.05), "pcb.clearance_broken": 1, "pcb.width_min": 0.25,
                                      "pcb.layers": 4, "pcb.parts": 2, "pcb.vias": 0, "pcb.track_mm": 14.1, "pcb.differs": 0}      # what a check can hold
    with pytest.raises(ValueError):
        pcb.clean_copper({"nets": {"A": {"pads": [], "tracks": {"in9": [[0, 0, 1, 1, 0.2]]}}}}, board)      # no such layer


def test_the_footprints_monet_knows_and_the_schematic_brought_onto_the_board():
    for name in footprints.EXAMPLES:
        assert pcb.clean_footprint(name, footprints.footprint(name))["pads"], name
    assert footprints.footprint("DIP14")["pads"]["8"]["at"] == [7.62, 3.81] and footprints.footprint("teapot") is None
    c = circuits.clean({"parts": {"R1": {"kind": "resistor", "at": [0, 0]}, "Q1": {"kind": "npn", "at": [10.16, 0]}, "U1": {"kind": "nand", "at": [30.48, 0]},
                                  "G1": {"kind": "ground", "at": [12.7, -5.08]}},
                        "wires": [[5.08, 0, 5.08, 0]], "labels": []})      # R1.2 touches Q1.B; Q1.E is on the ground
    board = pcb.clean_board({"outline": [[0, 0], [30, 0], [30, 20], [0, 20]], "layers": ["top", "bottom"]})
    c2, b2, cu, said = pcb.sync(c, board, None)
    assert list(b2["parts"]) == ["R1", "Q1"] and "no footprint for U1" in said      # a gate is a quarter of a chip: the person names it
    assert c2["parts"]["Q1"]["footprint"] == "SOT23" and c2["parts"]["Q1"]["pads"] == {"B": ["1"], "E": ["2"], "C": ["3"]}
    assert all(p["at"][0] > 30 for p in b2["parts"].values())      # beside the board, to be moved where they go
    assert cu["nets"] == {"N$Q1.B": {"pads": ["R1.2", "Q1.1"]}}      # a net of one pad needs no copper
    f = pcb.facts(b2, cu, circuits.board_nets(c2))
    assert f["unrouted"] == 1 and f["differs"] == ["U1 is in the schematic and not on the board"]
    again = pcb.sync(c2, b2, cu)
    assert again[1]["parts"] == b2["parts"] and again[2] == cu and again[3].startswith("no new parts")


def test_the_three_literals_in_a_note():
    source = '"""A board.\n\nRules\n- none\n"""\nfrom monet import pcb\n\nCIRCUIT = {"parts": {}}\n\nBOARD = {"outline": [[0, 0], [10, 0], [10, 10]]}\n\n\ndef build():\n    return pcb.build(BOARD)\n'
    c = circuits.clean({"parts": {f"R{i}": {"kind": "resistor", "value": "10k", "at": [i * 12.7, 0]} for i in range(1, 30)}, "wires": [], "labels": []})
    changed = notes.set_literal(source, "CIRCUIT", c)
    assert notes.parse(changed)["circuit"] == c and max(map(len, changed.splitlines())) < 200      # a long one is written a part a line
    assert notes.geometry_key(changed) == notes.geometry_key(source)      # a circuit is no shape: nothing waits for a build
    moved = notes.set_literal(source, "BOARD", {"outline": [[0, 0], [20, 0], [20, 10]]})
    assert notes.geometry_key(moved) != notes.geometry_key(source)      # build() reads the board
    added = notes.set_literal(source, "COPPER", {"nets": {}})
    assert notes.parse(added)["copper"] == {"nets": {}} and notes.geometry_key(added) == notes.geometry_key(source)


SCH = """<?xml version="1.0" encoding="utf-8"?>
<eagle version="9.6.2"><drawing><schematic>
<libraries><library name="rcl">
<symbols>
<symbol name="R"><wire x1="-2.54" y1="-0.889" x2="2.54" y2="-0.889" width="0.254" layer="94"/><wire x1="2.54" y1="0.889" x2="-2.54" y2="0.889" width="0.254" layer="94"/>
<pin name="1" x="-5.08" y="0" visible="off" length="short" direction="pas"/><pin name="2" x="5.08" y="0" visible="off" length="short" direction="pas" rot="R180"/>
<text x="-3.81" y="1.4986" size="1.778" layer="95">&gt;NAME</text><text x="-3.81" y="-3.302" size="1.778" layer="96">&gt;VALUE</text></symbol>
<symbol name="GND"><wire x1="-1.905" y1="0" x2="1.905" y2="0" width="0.254" layer="94"/><pin name="GND" x="0" y="2.54" visible="off" length="short" direction="sup" rot="R270"/></symbol>
</symbols>
<devicesets>
<deviceset name="R" prefix="R" uservalue="yes"><gates><gate name="G$1" symbol="R" x="0" y="0"/></gates>
<devices><device name="" package="R0603"><connects><connect gate="G$1" pin="1" pad="1"/><connect gate="G$1" pin="2" pad="2"/></connects></device></devices></deviceset>
<deviceset name="GND" prefix="GND"><gates><gate name="1" symbol="GND" x="0" y="0"/></gates><devices><device name=""/></devices></deviceset>
</devicesets></library></libraries>
<parts><part name="R1" library="rcl" deviceset="R" device="" value="10k"/><part name="R2" library="rcl" deviceset="R" device="" value="4k7"/><part name="GND1" library="rcl" deviceset="GND" device=""/></parts>
<sheets><sheet>
<plain><text x="0" y="20" size="1.778" layer="97">a divider</text></plain>
<instances><instance part="R1" gate="G$1" x="10.16" y="10.16"/><instance part="R2" gate="G$1" x="25.4" y="10.16"/><instance part="GND1" gate="1" x="35.56" y="5.08"/></instances>
<nets>
<net name="MID" class="0"><segment><pinref part="R1" gate="G$1" pin="2"/><pinref part="R2" gate="G$1" pin="1"/><wire x1="15.24" y1="10.16" x2="20.32" y2="10.16" width="0.1524" layer="91"/></segment></net>
<net name="GND" class="0"><segment><pinref part="R2" gate="G$1" pin="2"/><pinref part="GND1" gate="1" pin="GND"/><wire x1="30.48" y1="10.16" x2="35.56" y2="10.16" width="0.1524" layer="91"/><wire x1="35.56" y1="10.16" x2="35.56" y2="7.62" width="0.1524" layer="91"/></segment></net>
<net name="IN" class="0"><segment><pinref part="R1" gate="G$1" pin="1"/><wire x1="5.08" y1="10.16" x2="2.54" y2="10.16" width="0.1524" layer="91"/><label x="2.54" y="10.16" size="1.778" layer="95"/></segment></net>
</nets></sheet></sheets>
</schematic></drawing></eagle>
"""
BRD = """<?xml version="1.0" encoding="utf-8"?>
<eagle version="9.6.2"><drawing><board>
<plain>
<wire x1="0" y1="0" x2="20" y2="0" width="0" layer="20"/><wire x1="20" y1="0" x2="20" y2="10" width="0" layer="20"/><wire x1="20" y1="10" x2="0" y2="10" width="0" layer="20"/><wire x1="0" y1="10" x2="0" y2="0" width="0" layer="20"/>
<text x="2" y="8" size="1" layer="21">DIV</text><hole x="18" y="8" drill="2"/>
</plain>
<libraries><library name="rcl"><packages><package name="R0603">
<smd name="1" x="-0.85" y="0" dx="1" dy="1.1" layer="1"/><smd name="2" x="0.85" y="0" dx="1" dy="1.1" layer="1"/>
<wire x1="-1.5" y1="0.7" x2="1.5" y2="0.7" width="0.12" layer="21"/><wire x1="-0.8" y1="-0.4" x2="0.8" y2="-0.4" width="0.1" layer="51"/><wire x1="0.8" y1="0.4" x2="-0.8" y2="0.4" width="0.1" layer="51"/>
<text x="-1.5" y="1" size="1" layer="25">&gt;NAME</text></package></packages></library></libraries>
<designrules name="x"><param name="mdWireWire" value="0.2mm"/><param name="msWidth" value="8mil"/><param name="layerSetup" value="(1*16)"/></designrules>
<elements><element name="R1" library="rcl" package="R0603" value="10k" x="5" y="5"/><element name="R2" library="rcl" package="R0603" value="4k7" x="12" y="5"/></elements>
<signals>
<signal name="MID"><contactref element="R1" pad="2"/><contactref element="R2" pad="1"/><wire x1="5.85" y1="5" x2="11.15" y2="5" width="0.3" layer="1"/></signal>
<signal name="GND"><contactref element="R2" pad="2"/><wire x1="12.85" y1="5" x2="15" y2="5" width="0.3" layer="1"/><via x="15" y="5" extent="1-16" drill="0.4"/>
<polygon width="0.2" layer="16" isolate="0.3"><vertex x="0.5" y="0.5"/><vertex x="19.5" y="0.5"/><vertex x="19.5" y="9.5"/><vertex x="0.5" y="9.5"/></polygon></signal>
<signal name="IN"><contactref element="R1" pad="1"/></signal>
</signals></board></drawing></eagle>
"""


def test_an_eagle_design_comes_in_as_a_note(tmp_path):
    (tmp_path / "divider.sch").write_text(SCH)
    (tmp_path / "divider.brd").write_text(BRD)
    c = eagle.circuit(tmp_path / "divider.sch")
    assert list(c["parts"]) == ["R1", "R2", "GND1"] and c["parts"]["R1"] == {"kind": "resistor", "symbol": "R", "value": "10k", "at": [10.16, 10.16],
                                                                                "nets": {"1": "IN", "2": "MID"}, "footprint": "R0603"}
    assert c["parts"]["GND1"]["kind"] == "ground" and len(c["wires"]) == 4
    assert circuits.netlist(c)["nets"] == {"GND": ["GND1.GND", "R2.2"], "IN": ["R1.1"], "MID": ["R1.2", "R2.1"]}
    board, cu = eagle.board(tmp_path / "divider.brd")
    assert board["layers"] == ["top", "bottom"] and board["holes"] == [[18.0, 8.0, 2.0]] and board["rules"]["clearance"] == 0.2 and board["rules"]["width"] == 0.2032
    assert board["footprints"]["R0603"]["body"]["size"] == [1.6, 0.8, 1.0] and board["parts"]["R2"] == {"footprint": "R0603", "at": [12.0, 5.0], "value": "4k7"}
    assert cu["pours"] == [{"net": "GND", "layer": "bottom", "outline": [[0.5, 0.5], [19.5, 0.5], [19.5, 9.5], [0.5, 9.5]], "clearance": 0.3}]
    f = pcb.facts(board, cu, circuits.board_nets(c))
    assert f["unrouted"] == 0 and f["differs"] == [] and f["vias"] == 1 and f["clearance_broken"] == 0
    eagle.main([str(tmp_path / "divider.sch"), str(tmp_path / "divider.brd"), str(tmp_path / "divider.py")])
    parsed = notes.parse((tmp_path / "divider.py").read_text())
    assert parsed["is_note"] and not parsed["error"] and parsed["circuit"] == c and parsed["board"] == board and parsed["copper"] == cu
    with pytest.raises(ValueError):
        eagle.circuit(tmp_path / "divider.brd")      # a board is no schematic


@pytest.mark.skipif(not (NODE / "node-8port-eth.brd").exists(), reason="the Adam Lights node's repository is not beside this one")
def test_the_adam_lights_node_comes_in_whole():
    """The first real board: 76 x 112 mm, two layers. Its own README says 107 nets, all routed, no clearance broken."""
    c = eagle.circuit(NODE / "node-8port-eth.sch")
    board, cu = eagle.board(NODE / "node-8port-eth.brd")
    f = pcb.facts(board, cu, circuits.board_nets(c))
    assert f["size"] == [76.0, 112.0, 1.6] and f["layers"] == 2 and f["parts"] == 133 and f["nets"] == 107
    assert f["unrouted"] == 0 and f["clearance_broken"] == 0 and f["clearance_mm"] >= f["rules"]["clearance"] and f["differs"] == [] and f["problems"] == []
    assert circuits.facts(c)["shorts"] == 0 and circuits.facts(c)["parts"] == 133


def test_the_blinker_is_a_board_with_its_parts_on_it(ws):
    """The template: a circuit, its board routed, and build() putting each part's own Note on its footprints."""
    p = ws.project("blinker")
    r = p.report("blinker")
    assert r["built"] and r["green"] and {c["id"]: c["value"] for c in r["checks"] if c["id"] in ("routed", "as-drawn", "clearance", "no-shorts")} == {
        "routed": 0, "as-drawn": 0, "clearance": 0.545, "no-shorts": 0}
    assert [x["name"] for x in r["parts"]] == ["board", "R1", "R3", "R2", "R4", "D1", "D2", "Q1", "Q2", "C1", "C2", "J1"]
    assert r["electronics"]["board"]["unrouted"] == 0 and "netlist" not in r["electronics"]["circuit"] and "broken" not in r["electronics"]["board"]
    rows = {n["name"]: n for n in p.status()["notes"]}
    assert rows["blinker"]["circuit"] and rows["blinker"]["board"] and rows["blinker"]["kind"] == "assembly" and "circuit" not in rows["led5"]
    assert set(rows["blinker"]["uses"]) == {"cap_radial", "led5", "resistor_axial", "to92"}


def test_a_boards_metal_and_solder_are_materials_of_monets(ws):
    """The PCB room draws plated metal by the shader of `copper` and solder by that of `solder`: two of Monet's own
    materials, with a density each, in every project (a project's own of the same name is drawn in their place)."""
    mats = ws.project("blinker").materials()
    for name, density in (("copper", 8.96), ("solder", 7.4)):
        assert not mats[name]["own"] and mats[name]["profile"]["density"] == density and mats[name]["profile"]["printed"] is False
        code = mats[name]["files"]["shader.glsl"]
        assert "void surface(inout Surface s)" in code and "s.metalness = 1.0" in code


def test_a_circuit_changed_waits_for_nothing_and_a_board_moved_waits_for_a_build(workspaces):
    p = workspaces.of("0d5b1d1e-0000-4000-8000-00000000e1ec", "electronics").project("blinker")
    got = p.electronics("blinker")
    assert got["facts"]["board"]["pieces"] == {} and got["facts"]["circuit"]["netlist"]["B1"] == ["C2.2", "Q1.B", "R3.2"]
    c = json.loads(json.dumps(got["circuit"]))
    c["parts"]["R2"]["value"] = "100k"
    after = p.set_electronics("blinker", circuit=c, was=got["sha"])
    assert after["sha"] != got["sha"] and after["circuit"]["parts"]["R2"]["value"] == "100k" and p.report("blinker")["state"] == "built"
    with pytest.raises(Problem) as stale:
        p.set_electronics("blinker", circuit=c, was=got["sha"])      # written over nothing: the sha is of what was read
    assert stale.value.status == 409 and stale.value.extra["current"]["sha"] == after["sha"]
    with pytest.raises(Problem):
        p.set_electronics("blinker", circuit={"parts": {"R1": {"kind": "teapot", "at": [0, 0]}}})      # checked as it is taken
    assert p.electronics("blinker")["sha"] == after["sha"]
    b = json.loads(json.dumps(after["board"]))
    b["parts"]["Q1"]["at"] = [14, 11]
    moved = p.set_electronics("blinker", board=b, was=after["sha"])
    assert moved["facts"]["board"]["unrouted"] == 1 and list(moved["facts"]["board"]["pieces"]) == ["C1"]      # its pads left their tracks
    assert p.report("blinker")["state"] == "stale"      # a part moved is a changed shape
    fresh = p.new_electronics("amp")
    assert fresh["circuit"] == {"parts": {}, "wires": [], "labels": []} and fresh["is_note"] and p.status()["notes"][0]["name"] == "amp"
    with pytest.raises(Problem):
        p.new_electronics("amp")
