"""BOM groups (issue #15): an entry's `group`, "New / Bed" for a subgroup, sorts the lines group by group."""
from monet import bom


def parts(*names):
    return [{"name": n} for n in names]


SPEC = {
    "base": {"buy": "the base", "group": "Donor A"},
    "plate": {"buy": "the plate", "group": "New/ Bed"},
    "leg_*": {"buy": "a leg"},
    "wheel": {"buy": "a wheel", "group": "Donor A"},
    "heater": {"buy": "the heater", "group": "New / Bed"},
    "_extra": [{"buy": "a pump", "qty": 1, "group": "New / Vacuum"}, {"buy": "the printer", "qty": 1, "group": "Second hand"},
               {"buy": "tape", "qty": 2}],
}


def test_the_lines_come_group_by_group():
    b = bom.roll_up(SPEC, parts("plate", "leg_1", "base", "heater", "leg_2", "wheel"), {})
    assert list(b["bought"]) == ["the base", "a wheel", "the plate", "the heater", "a pump", "the printer", "a leg", "tape"]
    assert b["bought"]["the plate"]["group"] == "New / Bed" and "group" not in b["bought"]["a leg"]
    assert b["bought"]["a leg"]["qty"] == 2 and b["problems"] == []


def test_no_groups_keeps_the_order_as_it_was():
    spec = {"b": {"buy": "B"}, "a": {"buy": "A"}}
    assert list(bom.roll_up(spec, parts("b", "a"), {})["bought"]) == ["B", "A"]


def test_a_group_must_be_a_name():
    assert bom.problems_of({"x": {"buy": "X", "group": 3}}) and bom.problems_of({"_extra": [{"buy": "Y", "group": " / "}]})
    assert not bom.problems_of(SPEC)


def test_the_csv_has_the_group():
    text = bom.as_csv(bom.roll_up(SPEC, parts("plate", "base"), {}))
    assert text.splitlines()[0].endswith(",group") and "buy,the plate,1,,,,,plate,New / Bed" in text
