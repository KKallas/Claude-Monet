"""The doors: the canvas API, the agent's door over plain HTTP (POST), and the upload of what the
agent built on its own computer."""
import contextlib
import json
import tempfile
import time
from pathlib import Path

import pytest
from starlette.testclient import TestClient

from monet.app import ROOT, create_app
from monet.build import build, zipped


def agent_builds(client, reg, project, note, exports=()):
    """What monet.py build does: the project's files from the agent's door, built here, the build uploaded."""
    files = client.post(f"/w/{reg['id']}/agent/sources", json={"project": project}).json()["files"]
    with tempfile.TemporaryDirectory() as t:
        for name, text in files.items():
            (Path(t) / name).write_text(text)
        build(Path(t), note, Path(t) / "out" / note, exports)
        return client.post(f"/w/{reg['id']}/upload/{project}/{note}", content=zipped(Path(t) / "out" / note),
                           headers={"content-type": "application/zip"}).json()


@contextlib.contextmanager
def browser(app):
    """Another browser at the same server: its own cookies. (The server itself is started once, by `live`.)"""
    yield TestClient(app)


def login(c, card, password="correct horse"):
    """Open a card link the way the login page does: the first time it sets the password."""
    return c.post("/api/login", json={"card": card, "password": password})


@pytest.fixture(scope="module")
def app(tmp_path_factory):
    root = tmp_path_factory.mktemp("monet")
    return create_app(root / "storage", root / "data", max_users=4)


@pytest.fixture(scope="module")
def live(app):
    """The server, started. Nobody is logged in here."""
    with TestClient(app) as c:
        yield c


@pytest.fixture(scope="module")
def admin(app, live):
    """A browser logged in as the built-in admin."""
    with browser(app) as c:
        assert login(c, app.state.admin["card"]).status_code == 200
        yield c


@pytest.fixture(scope="module")
def client(app, admin):
    """A browser logged in as mari, a user the admin let in."""
    made = admin.post("/api/users", json={"username": "mari", "name": "Mari Maasikas"}).json()["user"]
    with browser(app) as c:
        assert login(c, made["card"]).json()["home"] == "/w/mari"
        yield c


@pytest.fixture(scope="module")
def reg(client):
    """Where mari's agent comes in ("id": her agent key), and where she does ("name")."""
    state = client.get("/w/mari/api/state").json()
    return {"id": state["agent"].rsplit("/", 1)[1], "name": "mari"}


def test_the_api_describes_itself(app):
    with browser(app) as nobody:
        text = nobody.get("/api").text
        assert "agent link" in text and "### write_note" in text and "monet.py build" in text and "/upload/PROJECT/NOTE" in text
        assert "source_b64" not in text and "part=1" not in text and "GET  " not in text and "<" not in text and "register" not in text
        assert nobody.get("/llms.txt").text == text
        v = nobody.get("/api/version").json()
        assert v["license"] == "AGPL-3.0-or-later" and "starter" in v["templates"]
        assert nobody.get("/skill.zip").status_code == 200 and nobody.get("/healthz").json() == {"ok": True}


def test_a_deploy_on_its_way_and_how_long_it_took(tmp_path):
    data = tmp_path / "data"
    data.mkdir()
    running = TestClient(create_app(tmp_path / "storage", data)).get("/api/version").json()["commit"]
    # deploy.yml leaves a note as it starts building; until that build runs, the version says it is coming
    (data / "coming.json").write_text(json.dumps({"commit": "f00ba47", "since": time.time() - 30}))
    v = TestClient(create_app(tmp_path / "storage", data)).get("/api/version").json()
    assert v["coming"]["commit"] == "f00ba47" and v["coming"]["expect"] == 240 and v["coming"]["now"] - v["coming"]["since"] >= 30
    # a note nobody followed up is forgotten
    (data / "coming.json").write_text(json.dumps({"commit": "f00ba47", "since": time.time() - 3600}))
    assert TestClient(create_app(tmp_path / "storage", data)).get("/api/version").json()["coming"] is None
    # the build it named comes up: it is not coming any more, and the time it took makes the next estimate
    (data / "coming.json").write_text(json.dumps({"commit": running, "since": time.time() - 200}))
    assert TestClient(create_app(tmp_path / "storage", data)).get("/api/version").json()["coming"] is None
    assert not (data / "coming.json").exists() and json.loads((data / "deploys.json").read_text()) == [200]
    (data / "coming.json").write_text(json.dumps({"commit": "f00ba48", "since": time.time()}))
    assert TestClient(create_app(tmp_path / "storage", data)).get("/api/version").json()["coming"]["expect"] == 200
    # a note left when the push started its run (the tests and all) says where it stands, and is timed apart
    (data / "coming.json").write_text(json.dumps({"commit": "f00ba49", "since": time.time() - 60, "whole": True, "stage": "testing"}))
    v = TestClient(create_app(tmp_path / "storage", data)).get("/api/version").json()["coming"]
    assert v["stage"] == "testing" and v["expect"] == 8 * 60
    (data / "coming.json").write_text(json.dumps({"commit": running, "since": time.time() - 800, "whole": True, "stage": "building"}))
    TestClient(create_app(tmp_path / "storage", data)).get("/api/version")
    assert json.loads((data / "deploys-whole.json").read_text()) == [800] and json.loads((data / "deploys.json").read_text()) == [200]
    (data / "coming.json").write_text(json.dumps({"commit": "f00ba4a", "since": time.time(), "whole": True, "stage": "nonsense"}))
    v = TestClient(create_app(tmp_path / "storage", data)).get("/api/version").json()["coming"]
    assert v["expect"] == 800 and v["stage"] == "building"


def test_nothing_of_a_workspace_without_a_login(app, reg):
    with browser(app) as nobody:
        assert nobody.get("/", follow_redirects=False).headers["location"] == "/login"
        assert nobody.get("/w/mari", follow_redirects=False).headers["location"] == "/login?next=/w/mari"
        assert nobody.get("/users", follow_redirects=False).headers["location"] == "/login?next=/users"
        r = nobody.get("/w/mari/api/state")
        assert r.status_code == 401 and r.json()["login"] is True
        assert nobody.get("/w/mari/api/p/starter/n/rod_foot").status_code == 401
        assert nobody.get("/api/users").status_code == 401 and nobody.get("/api/me").json() == {"user": None, "home": None}
        # there is no signing up
        assert nobody.post("/api/start", json={}).status_code == 404 and nobody.get("/api/register").status_code == 404
        # the agent key opens the agent's door, and only that: not the person's
        assert nobody.post(f"/w/{reg['id']}/agent/status", json={}).json()["projects"] == ["blinker", "mg400_rakis", "starter"]
        assert nobody.get(f"/w/{reg['id']}/agent/status").status_code == 405      # tools are called by POST
        assert nobody.get(f"/w/{reg['id']}/api/state").status_code == 401
        assert nobody.delete(f"/w/{reg['id']}/api/p/starter/n/rod_foot/checks/bed").status_code == 401
        # and a name is not a key
        assert nobody.post("/w/mari/agent/status", json={}).status_code == 404


def test_logging_in_the_card_the_password_and_the_wrong_one(app, admin):
    made = admin.post("/api/users", json={"username": "jaan", "name": "Jaan"}).json()["user"]
    assert made["hasPassword"] is False and made["projects"] == ["blinker", "mg400_rakis", "starter"]
    with browser(app) as c:
        assert c.get(f"/api/login/card/{made['card']}").json() == {"username": "jaan", "name": "Jaan", "hasPassword": False}
        # a username alone cannot set a first password: knowing a name is not enough to claim the account
        r = c.post("/api/login", json={"username": "jaan", "password": "something long"})
        assert r.status_code == 400 and r.json()["needsCard"] is True
        assert login(c, made["card"], "short").status_code == 400
        assert login(c, made["card"], "a good password").json()["home"] == "/w/jaan"
        assert c.get("/api/me").json()["user"]["username"] == "jaan"
        assert c.get("/", follow_redirects=False).headers["location"] == "/w/jaan"
        assert c.get("/w/jaan").status_code == 200
        # one user is not another: mari's workspace is not there for jaan, and neither are the users
        assert c.get("/w/mari/api/state").status_code == 404 and c.get("/w/mari", follow_redirects=False).headers["location"] == "/w/jaan"
        assert c.get("/api/users").status_code == 403
        c.post("/api/logout")
        assert c.get("/w/jaan/api/state").status_code == 401
        assert c.post("/api/login", json={"username": "jaan", "password": "wrong"}).status_code == 401
        assert c.post("/api/login", json={"username": "jaan", "password": "a good password"}).status_code == 200
        # changing the password ends the other sessions and keeps this one
        assert c.put("/api/me/password", json={"current": "nope", "password": "another good one"}).status_code == 401
        assert c.put("/api/me/password", json={"current": "a good password", "password": "another good one"}).status_code == 200
        assert c.get("/w/jaan/api/state").status_code == 200
    # HTTP Basic, for scripts
    with browser(app) as script:
        assert script.get("/w/jaan/api/state", auth=("jaan", "another good one")).status_code == 200
        assert script.get("/w/jaan/api/state", auth=("jaan", "a good password")).status_code == 401


def test_the_admin_keeps_the_users(app, admin, reg):
    listing = admin.get("/api/users").json()
    assert [u["username"] for u in listing["users"]] == ["admin", "jaan", "mari"] and listing["max"] == 4
    assert all("password" not in u and "key" not in u for u in listing["users"])          # never the hash, never the agent key
    assert any(e["type"] == "user-new" for e in listing["log"])
    jaan = next(u for u in listing["users"] if u["username"] == "jaan")
    assert admin.get(f"/api/users/{jaan['id']}/card.svg").text.startswith("<svg")
    assert admin.get("/users").status_code == 200 and admin.get("/w/mari/api/state").json()["workspace"]["username"] == "mari"     # an admin may look in
    assert admin.post("/api/users", json={"username": "Bad Name"}).status_code == 400
    assert admin.post("/api/users", json={"username": "mari"}).status_code == 409
    # the instance takes so many users and no more
    assert admin.post("/api/users", json={"username": "kati"}).status_code == 200
    full = admin.post("/api/users", json={"username": "peeter"})
    assert full.status_code == 409 and "takes 4 users" in full.json()["error"]
    kati = next(u for u in admin.get("/api/users").json()["users"] if u["username"] == "kati")
    assert admin.put(f"/api/users/{kati['id']}", json={"role": "admin", "name": "Kati K"}).json()["user"]["role"] == "admin"
    assert admin.delete(f"/api/users/{kati['id']}").status_code == 200
    root = app.state.admin
    assert admin.delete(f"/api/users/{root['id']}").status_code == 400 and admin.put(f"/api/users/{root['id']}", json={"role": "user"}).status_code == 400
    # a forgotten password: cleared, signed out everywhere, the card asks for a new one
    with browser(app) as c:
        assert c.post("/api/login", json={"username": "jaan", "password": "another good one"}).status_code == 200
        assert admin.post(f"/api/users/{jaan['id']}/reset").json()["user"]["hasPassword"] is False
        assert c.get("/w/jaan/api/state").status_code == 401
        assert login(c, jaan["card"], "third time lucky").status_code == 200
        # a lost card: the old link stops working
        new = admin.post(f"/api/users/{jaan['id']}/card").json()["user"]["card"]
        assert new != jaan["card"] and c.get(f"/api/login/card/{jaan['card']}").status_code == 404
        # an agent link that got out: a new key, by the user or by the admin, and the old one is dead at once
        old = c.get("/w/jaan/api/state").json()["agent"]
        mine = c.post("/w/jaan/api/key", json={}).json()["agent"]
        assert mine != old and c.post(old.split("testserver", 1)[1] + "/agent/status", json={}).status_code == 404
        assert c.post(mine.split("testserver", 1)[1] + "/agent/status", json={}).json()["projects"]
        admin.post(f"/api/users/{jaan['id']}/key")
        assert c.post(mine.split("testserver", 1)[1] + "/agent/status", json={}).status_code == 404
    # the folders of the working files are named by user id, never by a name or a key
    names = {q.name for q in app.state.workspaces.storage.iterdir()}
    assert jaan["id"] in names and "mari" not in names and reg["id"] not in names


def test_the_agent_writes_builds_here_and_uploads(client, reg):
    """The server keeps a Note and never runs it: the agent builds it on its own computer from the files the server
    has, and uploads what the build left. Then it is built, measured and checked."""
    agent = f"/w/{reg['id']}/agent"
    assert "write_note" in client.get(agent).json()["tools"]
    source = "from build123d import *\nPARAMS = dict(d=8.0)\nTAGS = {\"pin\": {\"kind\": \"boss\", \"axis\": \"Z\", \"at\": [0, 0], \"diameter\": 8.0}}\ndef build(p=PARAMS):\n    return Cylinder(p[\"d\"] / 2, 20)\n"
    sent = client.post(f"{agent}/write_note", json={"project": "starter", "note": "peg", "source": source}).json()
    assert sent["state"] == "unbuilt" and "monet.py build starter peg" in sent["waiting"]
    r = agent_builds(client, reg, "starter", "peg")
    assert r["green"] and r["by"] == "agent" and r["tags"]["pin"]["measure"]["diameter"] == 8.0
    r = client.post(f"{agent}/add_check", json={"project": "starter", "note": "peg", "what": "tag.pin.diameter", "min": 7.9, "max": 8.1}).json()
    assert r["added"]["min"] == 7.9 and r["report"]["green"]
    client.post(f"{agent}/write_note", json={"project": "starter", "note": "peg", "source": source.replace("8.0", "9.0")})
    r = agent_builds(client, reg, "starter", "peg")
    assert not r["green"] and [c["id"] for c in r["checks"] if not c["ok"]] == ["tag-pin-diameter"]
    client.post(f"{agent}/write_note", json={"project": "starter", "note": "peg", "source": source})
    assert agent_builds(client, reg, "starter", "peg")["green"]
    # an upload is a build of what the server has, by name, or nothing
    up = f"/w/{reg['id']}/upload/starter/peg"
    assert "as a zip" in client.post(up, json={}).json()["error"]
    assert "not a zip" in client.post(up, content=b"nope", headers={"content-type": "application/zip"}).json()["error"]
    assert client.post(f"/w/{reg['name']}/upload/starter/peg", content=b"", headers={"content-type": "application/zip"}).status_code == 404
    # no Note by GET, in parts or as base64 any more
    assert client.get(f"{agent}/write_note", params={"project": "starter", "note": "peg", "source": source}).status_code == 405
    assert client.post(f"{agent}/write_note", json={"project": "starter", "note": "peg", "source_b64": "eA"}).status_code == 400


def test_a_mistake_has_its_status(client, reg):
    agent = f"/w/{reg['id']}/agent"
    r = client.post(f"{agent}/check", json={"project": "nope", "note": "x"})
    assert r.status_code == 404 and "no project" in r.json()["error"]
    assert client.post(f"{agent}/check", json={}).status_code == 400
    assert client.post(f"{agent}/nonsense", json={}).status_code == 404


def test_look_gives_the_address_of_a_picture(client, reg):
    r = client.post(f"/w/{reg['id']}/agent/look", json={"project": "starter", "note": "rod_foot", "views": "iso"}).json()
    path = r["image"].split("testserver", 1)[1]
    img = client.get(path)
    assert img.headers["content-type"] == "image/png" and img.content[:8] == b"\x89PNG\r\n\x1a\n"


def test_the_person_points_and_tags_and_the_agent_sees_it(client, reg):
    w, h = f"/w/{reg['id']}", f"/w/{reg['name']}"
    n = f"{h}/api/p/starter/n/rod_foot"
    faces = client.get(f"{n}/faces.json").json()["faces"]
    top = next(f for f in faces if f["type"] == "plane" and f["normal"][2] > 0.99 and abs(f["center"][2] - 22.4) < 0.01)
    assert not client.post(f"{w}/agent/selection", json={"project": "starter"}).json()["selected"]
    client.post(f"{h}/api/p/starter/selection", json={"note": "rod_foot", "face": top, "point": top["center"], "tags": []})
    sel = client.post(f"{w}/agent/selection", json={"project": "starter"}).json()
    assert sel["selected"] and sel["selector"] == {"kind": "planar_face", "normal": "+Z", "at": 22.4}
    report = client.post(f"{n}/tags", json={"name": "clamp_face", "role": "the clamp presses here", "face": top}).json()
    assert report["green"] and report["tags"]["clamp_face"]["resolved"]
    note = client.get(n).json()
    assert note["tags"]["clamp_face"] == {"kind": "planar_face", "normal": "+Z", "at": 22.4, "role": "the clamp presses here"}
    assert note["tag_faces"]["clamp_face"] == [top["i"]] and note["load_check"]["status"] == "new"
    assert client.delete(f"{n}/tags/clamp_face").json()["green"]
    assert "clamp_face" not in client.get(n).json()["tags"]


def test_pointing_at_a_part_of_an_assembly(client, reg):
    w, h = f"/w/{reg['id']}", f"/w/{reg['name']}"
    described = client.get(f"{h}/api/p/mg400_rakis/n/rakis/faces.json").json()
    assert len(described["parts"]) == 14
    part = next(p for p in described["parts"] if p["name"] == "L_back_pos")
    face = described["faces"][part["faces"][0]]
    client.post(f"{h}/api/p/mg400_rakis/selection", json={"note": "rakis", "face": face, "point": face["center"], "tags": [], "part": part["name"]})
    assert client.post(f"{w}/agent/selection", json={"project": "mg400_rakis"}).json()["part"] == "L_back_pos"
    notes = {n["name"]: n["kind"] for n in client.get(f"{h}/api/p/mg400_rakis").json()["notes"]}
    assert notes["rakis"] == "assembly"
    assert len(client.post(f"{w}/agent/check", json={"project": "mg400_rakis", "note": "rakis"}).json()["parts"]) == 14


def test_the_agent_sees_a_selection_of_many_things(client, reg):
    w, h = f"/w/{reg['id']}", f"/w/{reg['name']}"
    d = client.get(f"{h}/api/p/starter/n/rod_foot/faces.json").json()
    face = {k: v for k, v in d["faces"][0].items() if k != "tris"}
    edge = {k: v for k, v in d["edges"][0].items() if k not in ("segs", "p")}
    items = [{"kind": "face", **face}, {"kind": "edge", **edge}, {"kind": "vertex", "at": d["points"][0]["at"]}, {"kind": "part", "name": "rod_foot"}]
    client.post(f"{h}/api/p/starter/selection", json={"note": "rod_foot", "mode": "edge", "count": 4, "items": items, "measure": {"length, mm": 45}})
    sel = client.post(f"{w}/agent/selection", json={"project": "starter"}).json()
    assert sel["selected"] and sel["mode"] == "edge" and sel["count"] == 4 and sel["measure"] == {"length, mm": 45}
    assert [i["kind"] for i in sel["items"]] == ["face", "edge", "vertex", "part"]
    assert [i["selector"]["kind"] for i in sel["items"]] == ["planar_face", "edge", "point", "object"]      # how each would be found again
    assert sel["items"][1]["type"] == "line" and sel["items"][2]["at"] == d["points"][0]["at"]
    client.post(f"{h}/api/p/starter/selection", json={})               # cleared in the canvas
    assert not client.post(f"{w}/agent/selection", json={"project": "starter"}).json()["selected"]


def test_a_tag_of_several_things_and_a_check_on_what_lies_between(client, reg):
    w, h = f"/w/{reg['id']}", f"/w/{reg['name']}"
    n = f"{h}/api/p/starter/n/rod_foot"
    d = client.get(f"{n}/faces.json").json()
    flat = lambda z, up: next({k: v for k, v in f.items() if k != "tris"} for f in d["faces"]
                              if f["type"] == "plane" and f["normal"][2] * up > 0.99 and abs(f["center"][2] - z) < 0.01)
    report = client.post(f"{n}/tags", json={"name": "height", "role": "overall height",
                                           "items": [{"kind": "face", **flat(0, -1)}, {"kind": "face", **flat(22.4, 1)}]}).json()
    assert report["green"] and report["tags"]["height"]["measure"] == {"count": 2, "area": 2016.0, "distance": 22.4}
    note = client.get(n).json()
    assert note["tags"]["height"] == {"kind": "group", "role": "overall height", "of": [
        {"kind": "planar_face", "normal": "-Z", "at": 0.0}, {"kind": "planar_face", "normal": "+Z", "at": 22.4}]}
    assert len(note["tag_hits"]["height"]["faces"]) == 2
    # the dimension has a name now: a check holds it
    assert client.post(f"{n}/checks", json={"what": "tag.height.distance", "min": 22.3, "max": 22.5, "why": "fits under the shelf"}).json()["report"]["green"]
    edge = {k: v for k, v in d["edges"][0].items() if k not in ("segs", "p")}
    mixed = client.post(f"{n}/tags", json={"name": "corner_edge", "items": [{"kind": "edge", **edge}, {"kind": "vertex", "at": d["points"][0]["at"]}]}).json()
    assert mixed["green"] and client.get(n).json()["tag_hits"]["corner_edge"] == {"faces": [], "edges": [0], "points": [0], "parts": [], "curves": []}
    assert client.post(f"{n}/tags", json={"name": "nothing", "items": []}).status_code == 400
    for name in ("height", "corner_edge"):
        client.delete(f"{n}/tags/{name}")
    client.delete(f"{n}/checks/tag-height-distance")


def test_a_sketch_becomes_a_tag_on_its_face(client, reg):
    w, h = f"/w/{reg['id']}", f"/w/{reg['name']}"
    n = f"{h}/api/p/starter/n/rod_foot"
    top = next({k: v for k, v in f.items() if k != "tris"} for f in client.get(f"{n}/faces.json").json()["faces"]
               if f["type"] == "plane" and f["normal"][2] > 0.99 and abs(f["center"][2] - 22.4) < 0.01)
    drawing = {"plane": {"origin": [0, 0, 22.4], "normal": [0, 0, 1], "x": [1, 0, 0]},
               "curves": [{"type": "rect", "at": [-9, -3], "size": [15, 7]}, {"type": "circle", "center": [13, 0], "r": 3}]}
    report = client.post(f"{n}/tags", json={"name": "pocket", "role": "cut 3 deep", "sketch": drawing, "face": top}).json()
    assert report["green"] and report["tags"]["pocket"] == {"resolved": True, "measure": {"curves": 2, "closed": 2}}
    tag = client.get(n).json()["tags"]["pocket"]
    assert tag["kind"] == "sketch" and tag["on"] == {"kind": "planar_face", "normal": "+Z", "at": 22.4} and tag["role"] == "cut 3 deep"
    assert tag["curves"][0] == {"type": "rect", "at": [-9.0, -3.0], "size": [15.0, 7.0]}
    assert client.post(f"{n}/tags", json={"name": "bad", "sketch": {"plane": {}, "curves": []}}).status_code == 400
    # the agent reads the drawing where it reads everything else
    assert "pocket" in client.post(f"{w}/agent/read_note", json={"project": "starter", "note": "rod_foot"}).json()["source"]
    client.delete(f"{n}/tags/pocket")


def test_a_plane_on_a_face_and_a_sketch_on_that_plane(client, reg):
    w, h = f"/w/{reg['id']}", f"/w/{reg['name']}"
    n = f"{h}/api/p/starter/n/rod_foot"
    top = next({k: v for k, v in f.items() if k != "tris"} for f in client.get(f"{n}/faces.json").json()["faces"]
               if f["type"] == "plane" and f["normal"][2] > 0.99 and abs(f["center"][2] - 22.4) < 0.01)
    frame = {"origin": [0, 0, 27.4], "normal": [0, 0, 1], "x": [1, 0, 0]}
    report = client.post(f"{n}/tags", json={"name": "label_plane", "plane": {"plane": frame, "offset": 5}, "face": top}).json()
    assert report["green"] and report["tags"]["label_plane"] == {"resolved": True, "measure": {"offset": 5.0}}
    tag = client.get(n).json()["tags"]["label_plane"]
    assert tag["kind"] == "plane" and tag["offset"] == 5.0 and tag["on"] == {"kind": "planar_face", "normal": "+Z", "at": 22.4}
    drawing = {"plane": tag["plane"], "plane_name": "label_plane", "on": tag["on"], "curves": [{"type": "rect", "at": [-5, -2], "size": [9, 5]}]}
    assert client.post(f"{n}/tags", json={"name": "label", "sketch": drawing}).json()["green"]
    label = client.get(n).json()["tags"]["label"]
    assert label["plane_name"] == "label_plane" and label["on"] == tag["on"] and label["plane"]["origin"] == [0.0, 0.0, 27.4]
    assert client.post(f"{n}/tags", json={"name": "bad", "plane": {"plane": {"origin": [0, 0, 0]}}}).status_code == 400
    # the distance of the plane off its face, changed afterwards: what was drawn on it goes with it
    moved = client.put(f"{n}/planes/label_plane", json={"offset": 8}).json()
    assert moved["green"] and moved["tags"]["label_plane"]["measure"] == {"offset": 8.0}
    after = client.get(n).json()["tags"]
    assert after["label_plane"]["plane"]["origin"] == [0.0, 0.0, 30.4] and after["label"]["plane"]["origin"] == [0.0, 0.0, 30.4]
    assert after["label"]["curves"] == label["curves"]
    assert client.put(f"{n}/planes/nope", json={"offset": 1}).status_code == 404 and client.put(f"{n}/planes/label_plane", json={"offset": "far"}).status_code == 400
    # a plane like Top, a distance off it: no face under it
    copy = client.post(f"{n}/tags", json={"name": "top_1", "plane": {"plane": {"origin": [0, 0, 10], "normal": [0, 0, 1], "x": [1, 0, 0]}, "offset": 10, "base": "top"}}).json()
    assert copy["green"] and client.get(n).json()["tags"]["top_1"] == {"kind": "plane", "plane": {"origin": [0.0, 0.0, 10.0], "normal": [0.0, 0.0, 1.0], "x": [1.0, 0.0, 0.0]}, "offset": 10.0, "base": "top"}
    # one line of the sketch, named by itself, and seen by the agent as something selected
    one = client.post(f"{n}/tags", json={"name": "label_edge", "role": "engrave along it", "items": [{"kind": "curve", "sketch": "label", "index": 0, "curve": label["curves"][0]}]}).json()
    assert one["green"] and one["tags"]["label_edge"] == {"resolved": True, "measure": {"length": 28.0, "closed": True}}
    assert client.get(n).json()["tag_hits"]["label_edge"]["curves"] == ["label:0"]
    client.post(f"{h}/api/p/starter/selection", json={"note": "rod_foot", "mode": "edge", "items": [{"kind": "curve", "sketch": "label", "index": 0, "curve": label["curves"][0], "role": ""}]})
    item = client.post(f"{w}/agent/selection", json={"project": "starter"}).json()["items"][0]
    assert item["kind"] == "curve" and item["selector"]["kind"] == "sketch_curve" and item["selector"]["sketch"] == "label"
    client.post(f"{h}/api/p/starter/selection", json={})
    for name in ("label_edge", "label", "label_plane", "top_1"):
        client.delete(f"{n}/tags/{name}")


def test_what_a_part_is_made_of(client, reg):
    w, h = f"/w/{reg['id']}", f"/w/{reg['name']}"
    looks = client.put(f"{h}/api/p/starter/looks", json={"names": ["rod_foot"], "material": "aluminium", "color": "#AA3311"}).json()["looks"]
    assert looks == {"rod_foot": {"material": "aluminium", "color": "#aa3311"}}
    assert client.put(f"{h}/api/p/starter/looks", json={"names": ["rod_foot"], "color": None}).json()["looks"] == {"rod_foot": {"material": "aluminium"}}
    assert client.get(f"{h}/api/p/starter").json()["looks"] == {"rod_foot": {"material": "aluminium"}}
    assert client.put(f"{h}/api/p/starter/looks", json={"names": ["rod_foot"], "material": "gold"}).status_code == 400
    assert client.put(f"{h}/api/p/starter/looks", json={"names": ["rod_foot"], "color": "red"}).status_code == 400
    # the sample comes with its pipes in aluminium
    assert client.get(f"{h}/api/p/mg400_rakis").json()["looks"]["pipe_long_pos"] == {"material": "aluminium"}


def test_checks_are_the_persons_to_change(client, reg):
    n = f"/w/{reg['name']}/api/p/starter/n/rod_foot"
    assert client.post(f"{n}/checks", json={"what": "size_x", "max": 40, "why": "fits the drawer"}).json()["report"]["green"] is False
    assert client.put(f"{n}/checks/size-x", json={"what": "size_x", "max": 50}).json()["report"]["green"]
    # Find looks through every Note's checks as kept, and the canvas changes one from there
    kept = client.get(f"/w/{reg['name']}/api/p/starter/checks").json()["checks"]
    assert {"id": "size-x", "what": "size_x", "max": 50.0, "why": "", "by": "user", "expect": "≤ 50.0"} in kept["rod_foot"]
    assert client.get(f"/w/{reg['id']}/api/p/starter/checks").status_code in (401, 403, 404)      # the person's door only
    assert client.delete(f"{n}/checks/size-x").json()["report"]["green"]
    assert client.delete(f"{n}/checks/size-x").status_code == 404
    # the agent's door has no such tools
    assert set(client.get(f"/w/{reg['id']}/agent").json()["tools"]) & {"delete_check", "put_check", "acknowledge", "delete_note"} == set()


def test_save_versions_export_over_http(client, reg):
    w, h = f"/w/{reg['id']}", f"/w/{reg['name']}"
    saved = client.post(f"{w}/agent/save", json={"project": "starter", "message": "first"}).json()
    assert saved["saved"] and saved["version"] == 1
    assert client.post(f"{w}/agent/versions", json={"project": "starter"}).json()["versions"][0]["message"] == "first"
    assert "--export stl" in client.post(f"{w}/agent/export", json={"project": "starter", "note": "rod_foot", "format": "stl"}).json()["error"]
    agent_builds(client, reg, "starter", "rod_foot", exports=("stl",))
    url = client.post(f"{w}/agent/export", json={"project": "starter", "note": "rod_foot", "format": "stl"}).json()["url"]
    stl = client.get(url.split("testserver", 1)[1])
    assert stl.status_code == 200 and "rod_foot.stl" in stl.headers["content-disposition"]
    assert client.get(f"{h}/api/p/starter/n/rod_foot/fingerprint.json").json()["fingerprint"]["solids"] == 1
    assert client.get(f"{h}/api/p/starter").json()["version"] == 1


def test_what_agents_change_is_written_down(app, admin, client, reg):
    client.post(f"/w/{reg['id']}/agent/save", json={"project": "starter", "message": "again"})
    log = admin.get("/api/users").json()["log"]
    assert any(e["type"] == "agent" and e["user"] == "mari" and e["tool"] == "write_note" and e["note"] == "peg" for e in log)
    assert not any(e["type"] == "agent" and e.get("tool") in ("status", "look", "check") for e in log)      # looking is not written down
    assert next(u for u in admin.get("/api/users").json()["users"] if u["username"] == "mari")["lastAgent"]


def test_projects_are_archived_uploaded_and_deleted_by_the_person_only(app, admin, client, reg):
    rows = {p["name"]: p for p in client.get("/w/mari/api/projects").json()["projects"]}
    assert set(rows) == {"blinker", "mg400_rakis", "starter"} and rows["starter"]["version"] >= 1 and rows["mg400_rakis"]["notes"] == 10
    got = client.get("/w/mari/api/p/starter/archive.zip")
    assert got.headers["content-type"] == "application/zip" and 'filename="starter.zip"' in got.headers["content-disposition"]
    zipped = {"content": got.content, "headers": {"content-type": "application/zip"}}
    assert client.post("/w/mari/api/projects/upload?name=copy", **zipped).json() == {"project": "copy", "left_out": 0}
    assert client.get("/w/mari/api/p/copy").json()["version"] == rows["starter"]["version"]
    assert client.post("/w/mari/api/projects/upload?name=copy", **zipped).status_code == 409
    assert "lowercase" in client.post("/w/mari/api/projects/upload", **zipped).json()["error"]
    assert "as the body" in client.post("/w/mari/api/projects/upload?name=other", json={}).json()["error"]
    assert "not a zip" in client.post("/w/mari/api/projects/upload?name=other", content=b"nothing", headers={"content-type": "application/zip"}).json()["error"]
    # none of it through the agent's door: the key opens no route of the canvas, and there is no such tool
    agent = f"/w/{reg['id']}"
    with browser(app) as nobody:
        assert nobody.delete(f"{agent}/api/p/copy").status_code == 401 and nobody.get(f"{agent}/api/p/copy/archive.zip").status_code == 401
        assert nobody.post(f"{agent}/api/projects/upload?name=theirs", **zipped).status_code == 401
        assert nobody.delete("/w/mari/api/p/copy").status_code == 401
        for tool in ("delete_project", "upload_project", "archive"):
            assert nobody.post(f"{agent}/agent/{tool}", json={"project": "copy"}).status_code == 404
    assert client.delete(f"{agent}/api/p/copy").status_code == 404 and "copy" in client.get("/w/mari/api/state").json()["projects"]
    assert client.delete("/w/mari/api/p/copy").json() == {"deleted": "copy", "projects": ["blinker", "mg400_rakis", "starter"]}
    assert client.delete("/w/mari/api/p/copy").status_code == 404 and client.get("/w/mari/api/p/copy").status_code == 404
    log = admin.get("/api/users").json()["log"]
    assert [e["project"] for e in log if e["type"] in ("project-upload", "project-delete") and e["user"] == "mari"] == ["copy", "copy"]


def test_there_is_no_mcp_door(live, client, reg):
    """MCP was taken out (2026-11-14): the agent's door is plain HTTP, which the skill's script speaks."""
    rpc = {"jsonrpc": "2.0", "id": 1, "method": "tools/list", "params": {}}
    assert live.post(f"/w/{reg['id']}/mcp", json=rpc, headers={"accept": "application/json, text/event-stream"}).status_code == 404
    assert {"guide", "write_note", "look", "save", "selection"} <= set(live.get(f"/w/{reg['id']}/agent").json()["tools"])
    said = live.get("/api").text
    assert "/mcp" not in said and "MCP" not in said


def test_the_one_lines_script_is_for_anyone_and_holds_no_key(app):
    import io
    import zipfile
    r = TestClient(app).get("/start.py")
    assert r.status_code == 200 and "uv run https://<host>/start.py" in r.text and "/w/<agent key>" in r.text
    names = zipfile.ZipFile(io.BytesIO(TestClient(app).get("/skill.zip").content)).namelist()
    assert "monet/scripts/local.py" in names and "monet/scripts/builder.py" in names      # what it fetches and starts


def test_skill_zip(client):
    import io, zipfile
    names = zipfile.ZipFile(io.BytesIO(client.get("/skill.zip").content)).namelist()
    assert "monet/SKILL.md" in names and "monet/scripts/monet.py" in names and "monet/references/tags-and-checks.md" in names
    assert "monet/link.txt" not in names       # the public one carries nobody's key
    # the builder the agent builds with: this server's own Monet, and its kernel pinned to the version here
    z = zipfile.ZipFile(io.BytesIO(client.get("/skill.zip").content))
    assert {f"monet/lib/monet/{m}.py" for m in ("runner", "build", "derive", "note", "__init__")} <= set(names)
    assert z.read("monet/lib/monet/runner.py") == (ROOT / "monet" / "runner.py").read_bytes()
    from importlib.metadata import version
    assert f'"build123d=={version("build123d")}"' in z.read("monet/scripts/builder.py").decode()


def test_the_skill_carries_nobodys_key(admin, client, reg):
    """There was a download with the person's link in it (Connect your agent): gone with that dialog. The link reaches
    their computer in the one line of the Terminal, and is kept there (~/.config/monet/link)."""
    assert client.get("/w/mari/api/skill.zip").status_code == 404
    assert client.get("/w/mari/api/state").json()["mine"] is True and admin.get("/w/mari/api/state").json()["mine"] is False


LIDBOX = '''"""A box with a lid on a hinge pin, behind the box's back wall."""
from build123d import *

TAGS = {}


def build():
    base = Pos(3, 0, 0) * Box(34, 40, 10, align=(Align.CENTER, Align.CENTER, Align.MIN))
    lid = Pos(0, 0, 10) * Box(40, 40, 4, align=(Align.CENTER, Align.CENTER, Align.MIN)) - Pos(-15, 0, 12) * Rot(90, 0, 0) * Cylinder(1, 40)
    base.label, lid.label = "base", "lid"
    return Compound(children=[base, lid])
'''


def test_a_joint_made_in_the_canvas_and_a_pose_for_the_agent(client, reg):
    """The person picks the hinge's hole in Motion: the hole is tagged and the joint turns about it, in one write.
    What a pose hits is the canvas's to ask and the agent's to look at."""
    w, h = f"/w/{reg['id']}", f"/w/{reg['name']}"
    assert client.post(f"{w}/agent/write_note", json={"project": "starter", "note": "lidbox", "source": LIDBOX}).json()["state"] == "unbuilt"
    assert agent_builds(client, reg, "starter", "lidbox")["green"]
    n = f"{h}/api/p/starter/n/lidbox"
    hole = next(f for f in client.get(f"{n}/faces.json").json()["faces"] if f["type"] == "cylinder" and f["concave"])
    report = client.put(f"{n}/joints/hinge", json={"kind": "revolute", "moves": "lid", "on": "base", "face": hole, "range": [0, 120]}).json()
    assert report["green"], [c for c in report["checks"] if not c["ok"]]
    hinge = report["motion"]["joints"]["hinge"]
    assert hinge["resolved"] and abs(hinge["dir"][1]) == 1.0 and hinge["origin"][0] == -15.0 and hinge["origin"][2] == 12.0
    note = client.get(n).json()
    assert note["joints"]["hinge"]["axis"] == "hinge_axis" and note["tags"]["hinge_axis"]["kind"] == "round_hole"
    assert client.put(f"{n}/ground", json={"ground": "base"}).json()["motion"]["ground"] == ["base"]
    assert "GROUND = \"base\"" in client.get(n).json()["source"]

    # one way the lid lifts off its box, the other it goes into it
    one, other = (client.post(f"{n}/pose", json={"values": {"hinge": a}}).json()["clashes"] for a in (30, -30))
    assert sorted([one, other], key=len)[0] == [] and [p[:2] for p in sorted([one, other], key=len)[1]] == [["base", "lid"]]
    assert client.post(f"{n}/pose", json={"values": {"nope": 1}}).status_code == 400

    # the agent sees the same, with a picture
    seen = client.post(f"{w}/agent/pose", json={"project": "starter", "note": "lidbox", "values": "hinge=30"}).json()
    assert seen["values"]["hinge"] == 30 and "pose=hinge%3D30" in seen["image"]
    png = client.get(seen["image"].split("testserver", 1)[1])
    assert png.status_code == 200 and png.content[:4] == b"\x89PNG"
    assert client.post(f"{w}/agent/check", json={"project": "starter", "note": "lidbox"}).json()["motion"]["sweeps"]["hinge"]["clash_mm3"] >= 0

    # the canvas's way: the joint taken at once (the sweep is worked out when the Note is loaded again, a bar of how
    # far meanwhile); a joint that is no joint refused the same way
    spec = client.get(n).json()["joints"]["hinge"]
    assert client.put(f"{n}/joints/hinge?answer=saved", json={**spec, "range": [0, 100]}).json() == {"note": "lidbox", "saved": True}
    assert client.get(f"{n}/checking").json() == {}                                      # nothing being worked out
    assert client.get(n).json()["report"]["motion"]["joints"]["hinge"]["range"] == [0.0, 100.0]
    assert client.put(f"{n}/joints/hinge?answer=saved", json={**spec, "range": [9, 1]}).status_code == 400

    # and the person takes it away again
    assert "hinge" not in client.delete(f"{n}/joints/hinge").json()["motion"]["joints"]
    assert client.put(f"{n}/joints/bad name", json={"kind": "rigid", "moves": "lid", "on": "base"}).status_code == 400


def test_the_agent_leads_the_nose_and_sees_the_arm_there(client, reg):
    w = f"/w/{reg['id']}"
    r = client.post(f"{w}/agent/reach", json={"project": "mg400_rakis", "note": "mg400_blocks", "x": 250, "y": 120, "z": 200}).json()
    assert r["reached"] and r["off"] < 0.05 and r["tip"] == pytest.approx([250, 120, 200], abs=0.05), r
    assert r["clashes"] == [] and set(r["values"]) == {"j1", "j2", "j3", "j4"}
    png = client.get(r["image"].split("testserver", 1)[1])
    assert png.status_code == 200 and png.content[:4] == b"\x89PNG"
    far = client.post(f"{w}/agent/reach", json={"project": "mg400_rakis", "note": "mg400_blocks", "x": 900, "y": 0, "z": 0}).json()
    assert not far["reached"] and far["off"] > 100
    assert "no tips" in client.post(f"{w}/agent/reach", json={"project": "mg400_rakis", "note": "rakis", "x": 0, "y": 0, "z": 0}).json()["error"]


TRAY = '''"""A tray with two places for a peg: snap points, and the pegs put there (PLACED)."""
from build123d import *
import importlib

TAGS = {}

GROUND = "tray"

SNAPS = {"left": {"at": [-20, 0, 5], "on": "tray"}, "right": {"at": [20, 0, 5], "turn": 0, "on": "tray"}}

PLACED = {}


def build():
    tray = Box(60, 20, 5, align=(Align.CENTER, Align.CENTER, Align.MIN))
    tray.label = "tray"
    out = [tray]
    for name, spec in PLACED.items():
        part = Pos(*SNAPS[spec["at"]]["at"]) * Rot(0, 0, spec["turn"]) * importlib.import_module(spec["note"]).build()
        part.label = name
        out.append(part)
    return Compound(children=out)
'''


def test_a_note_is_put_at_a_snap_point_from_the_canvas(client, reg):
    """The person picks a snap point and a Note: it is written into PLACED and the agent builds it; until then the
    assembly waits, and the canvas has the snap points of its last build to show."""
    w, h = f"/w/{reg['id']}", f"/w/{reg['name']}"
    client.post(f"{w}/agent/write_note", json={"project": "starter", "note": "tray", "source": TRAY})
    assert agent_builds(client, reg, "starter", "tray")["green"]
    n = f"{h}/api/p/starter/n/tray"
    assert set(client.get(n).json()["snaps"]) == {"left", "right"}
    put = client.put(f"{n}/placed/peg_1", json={"note": "rod_foot", "at": "right", "turn": 90}).json()
    assert put["state"] == "stale" and "monet.py build starter tray" in put["waiting"]
    note = client.get(n).json()
    assert note["placed"] == {"peg_1": {"note": "rod_foot", "at": "right", "turn": 90}} and set(note["snaps"]) == {"left", "right"}
    r = agent_builds(client, reg, "starter", "tray")
    assert r["green"] and "peg_1" in [q["name"] for q in r["parts"]]
    assert r["motion"]["joints"]["peg_1_on"]["resolved"]          # it rides the tray it was put on
    # what cannot be put
    for body, why in (({"note": "nope", "at": "left"}, "not another Note"), ({"note": "tray", "at": "left"}, "not another Note"),
                      ({"note": "rod_foot", "at": "middle"}, "no snap point"), ({"note": "rod_foot", "at": "left", "turn": 45}, "turn is one of")):
        assert why in client.put(f"{n}/placed/peg_2", json=body).json()["error"]
    assert client.put(f"{n}/placed/Bad", json={"note": "rod_foot", "at": "left"}).status_code == 400
    assert client.delete(f"{n}/placed/peg_1").json()["state"] == "stale" and client.get(n).json()["placed"] == {}
    assert client.delete(f"{n}/placed/peg_1").status_code == 404
    # the agent's door has no such route: the person places, the agent builds
    assert client.put(f"{w}/api/p/starter/n/tray/placed/peg_1", json={"note": "rod_foot", "at": "left"}).status_code == 404
    client.post(f"{w}/agent/write_note", json={"project": "starter", "note": "tray", "source": TRAY})


def test_the_lamp_over_both_doors(client, reg):
    """The new tools over HTTP: the profile from the canvas, an animation from the agent, the BOM as a
    spreadsheet; each file from the door it belongs to."""
    from test_lamp import LAMP, LEAF, VERTEBRA
    w, h = f"/w/{reg['id']}", f"/w/{reg['name']}"
    assert client.post(f"{w}/agent/new_project", json={"name": "lamp_http", "material": "petg"}).json()["material"] == "petg"
    for name, source in (("leaf", LEAF), ("vertebra", VERTEBRA), ("lamp", LAMP)):
        client.post(f"{w}/agent/write_note", json={"project": "lamp_http", "note": name, "source": source})
    for name in ("leaf", "vertebra", "lamp"):
        assert agent_builds(client, reg, "lamp_http", name)["built"]
    got = client.put(f"{h}/api/p/lamp_http/profile", json={"material": "asa"}).json()
    assert got["material"] == "asa" and client.get(f"{h}/api/p/lamp_http").json()["profiles"]["materials"]["asa"]["max_temp_c"] == 90
    assert client.put(f"{h}/api/p/lamp_http/profile", json={"material": "nope"}).status_code == 400
    # the agent's timeline, as JSON in a query string's way too
    anim = {"fps": 10, "length": 10, "tracks": {"leaf_left": [[0, 0], [10, 90]]}}
    assert client.post(f"{w}/agent/animate", json={"project": "lamp_http", "note": "lamp", "animation": json.dumps(anim)}).json()["animation"]["length"] == 10
    # no video is drawn here (the canvas renders its own): neither door has a file of one
    assert client.post(f"{w}/agent/render_animation", json={"project": "lamp_http", "note": "lamp"}).status_code == 404
    assert client.get(f"{h}/api/p/lamp_http/n/lamp/animation.gif").status_code == 404
    assert client.get(f"{w}/file/p/lamp_http/n/lamp/animation.mp4").status_code == 404
    b = client.post(f"{w}/agent/bom", json={"project": "lamp_http", "note": "lamp"}).json()
    assert b["printed"]["vertebra"]["qty"] == 3
    csv = client.get(b["csv"].split("testserver", 1)[1])
    assert csv.headers["content-type"].startswith("text/csv") and "print,leaf,2" in csv.text
    assert client.get(f"{h}/api/p/lamp_http/n/lamp/bom").json()["unlisted"] == ["base"]
    assert client.get(f"{h}/api/p/lamp_http/docs").json()["boms"] == ["lamp"]      # the Docs room lists its BOM
    # a route belongs to one door: the person's BOM is not the agent's, the agent's file is not the person's
    assert client.get(f"{w}/api/p/lamp_http/n/lamp/bom").status_code in (401, 403, 404)
    assert client.get(f"/w/{reg['name']}/file/p/lamp_http/n/lamp/bom.csv").status_code == 404


def test_the_brief_is_the_projects_and_both_doors_read_and_write_it(admin, client, reg):
    """PROJECT.md: what the project is, where its repository and issues are, what is done, what comes next: how the
    one who worked on it leaves it for the next. No Note and no check: the agent may write it."""
    import io
    import zipfile
    door = f"/w/{reg['id']}/agent"
    assert client.post("/w/mari/api/projects", json={"name": "handed", "template": "starter"}).status_code == 200
    first = client.post(f"{door}/brief", json={"project": "handed"}).json()
    assert first["text"] == "" and first["updated"] is None and "## Next" in first["template"] and "## Log" in first["template"]
    assert reg["id"] not in first["template"]                              # the start names the canvas, never the key
    assert client.post(f"{door}/status", json={"project": "handed"}).json()["brief"] is None
    text = "# handed\n\nA rod foot.\n\n## Next\n\n1. print it\n"
    wrote = client.post(f"{door}/write_brief", json={"project": "handed", "text": text}).json()
    assert wrote["written"] and wrote["text"] == text and wrote["bytes"] == len(text)
    assert client.post(f"{door}/status", json={"project": "handed"}).json()["brief"]["bytes"] == len(text)
    # the person reads the same file in the canvas, and writes it
    assert client.get("/w/mari/api/p/handed/brief").json()["text"] == text
    rev = client.get("/w/mari/api/p/handed/rev").json()["rev"]
    mine = text + "\n## Log\n\n- by hand\n"
    assert client.put("/w/mari/api/p/handed/brief", json={"text": mine}).json()["text"] == mine
    assert client.get("/w/mari/api/p/handed/rev").json()["rev"] != rev        # the open canvases hear of it
    assert client.post(f"{door}/brief", json={"project": "handed"}).json()["text"] == mine
    # it is words, and so many of them
    assert client.post(f"{door}/write_brief", json={"project": "handed", "text": "x" * 64_001}).status_code == 413
    assert client.put("/w/mari/api/p/handed/brief", json={"text": 7}).status_code == 400
    assert client.post(f"{door}/brief", json={"project": "nope"}).status_code == 404
    # it travels with the project: in the archive, and back in from one
    packed = client.get("/w/mari/api/p/handed/archive.zip").content
    assert "handed/PROJECT.md" in zipfile.ZipFile(io.BytesIO(packed)).namelist()
    assert client.post("/w/mari/api/projects/upload?name=handed_on", content=packed, headers={"content-type": "application/zip"}).status_code == 200
    assert client.get("/w/mari/api/p/handed_on/brief").json()["text"] == mine
    # emptied, it is gone
    assert client.put("/w/mari/api/p/handed/brief", json={"text": "  \n"}).json()["text"] == ""
    assert client.post(f"{door}/status", json={"project": "handed"}).json()["brief"] is None
    for name in ("handed", "handed_on"):
        assert client.delete(f"/w/mari/api/p/{name}").status_code == 200


def test_the_docs_room_reads_and_writes_the_projects_markdown_and_carries_it(admin, client, reg):
    """The project's Markdown beside the Notes (the brief, its docs, its own skills): listed, read and written from
    both doors; a write over another's change is refused with what it is now; paths stay inside the project and out
    of what the server keeps; docs travel in the archive and every saved version."""
    import io
    import zipfile
    door, base = f"/w/{reg['id']}/agent", "/w/mari/api/p/written"
    assert client.post("/w/mari/api/projects", json={"name": "written", "template": "starter"}).status_code == 200
    assert client.get(f"{base}/docs").json()["docs"] == []
    made = client.put(f"{base}/doc/docs/wiring.md", json={"text": "# Wiring\n\nred is +5 V"}).json()
    assert made["path"] == "docs/wiring.md" and made["bytes"] == len("# Wiring\n\nred is +5 V\n")
    client.put(f"{base}/doc/PROJECT.md", json={"text": "# written\n"})
    client.post(f"{door}/write_doc", json={"project": "written", "path": ".claude/skills/print/SKILL.md", "text": "# Print it\n"})
    listed = client.get(f"{base}/docs").json()
    assert [d["path"] for d in listed["docs"]] == ["PROJECT.md", "docs/wiring.md", ".claude/skills/print/SKILL.md"]
    assert "rod_foot" in listed["notes"]
    assert client.post(f"{door}/brief", json={"project": "written"}).json()["text"] == "# written\n"      # the brief is a doc
    got = client.get(f"{base}/doc/docs/wiring.md").json()
    # written meanwhile by the agent: the canvas's write over it is refused, with what it is now
    client.post(f"{door}/write_doc", json={"project": "written", "path": "docs/wiring.md", "text": "# Wiring\n\nby the agent\n"})
    late = client.put(f"{base}/doc/docs/wiring.md", json={"text": "mine", "was": got["sha"]})
    assert late.status_code == 409 and late.json()["current"]["text"].endswith("by the agent\n")
    assert client.put(f"{base}/doc/docs/wiring.md", json={"text": "mine", "was": late.json()["current"]["sha"]}).status_code == 200
    texts = {d["path"]: d["text"] for d in client.post(f"{door}/docs", json={"project": "written"}).json()["docs"]}
    assert texts["docs/wiring.md"] == "mine\n"
    # only Markdown, only inside, never into what the server keeps
    for bad in ("x.py", "versions/0001/a.md", "out/a.md", ".git/a.md", "a/b/c/d/e.md", "%2e%2e/a.md", "..%2Fa.md", "attachments/a.md"):
        assert client.put(f"{base}/doc/{bad}", json={"text": "x"}).status_code in (400, 404), bad
    assert client.put(f"{base}/doc/a.md", json={"text": "x" * 64_001}).status_code == 413
    assert client.get(f"{base}/doc/nope.md").status_code == 404
    # it travels: the archive and back, a saved version
    packed = client.get(f"{base}/archive.zip").content
    names = zipfile.ZipFile(io.BytesIO(packed)).namelist()
    assert {"written/docs/wiring.md", "written/.claude/skills/print/SKILL.md", "written/PROJECT.md"} <= set(names)
    assert client.post("/w/mari/api/projects/upload?name=written_on", content=packed, headers={"content-type": "application/zip"}).status_code == 200
    assert client.get("/w/mari/api/p/written_on/doc/.claude/skills/print/SKILL.md").json()["text"] == "# Print it\n"
    # a zip that names a path outside, or a doc too deep, brings nothing of it
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("p/monet.json", "{}")
        z.writestr("p/../evil.md", "x")
        z.writestr("p/a/b/c/d/e.md", "x")
        z.writestr("p/docs/fine.md", "fine\n")
    assert client.post("/w/mari/api/projects/upload?name=written_zip", content=buf.getvalue(), headers={"content-type": "application/zip"}).status_code == 200
    assert [d["path"] for d in client.get("/w/mari/api/p/written_zip/docs").json()["docs"]] == ["docs/fine.md"]
    # emptied, it is gone, with its emptied folder
    client.delete(f"{base}/doc/docs/wiring.md")
    assert "docs/wiring.md" not in [d["path"] for d in client.get(f"{base}/docs").json()["docs"]]
    for name in ("written", "written_on", "written_zip"):
        assert client.delete(f"/w/mari/api/p/{name}").status_code == 200


def test_monets_own_words_are_read_only_beside_the_projects(client):
    files = [f["path"] for f in client.get("/w/mari/api/manual").json()["files"]]
    assert {"skill/monet/SKILL.md", "docs/REPOSITORY.md", "skill/monet/scripts/monet.py", "README.md"} <= set(files)
    assert client.get("/w/mari/api/manual/skill/monet/SKILL.md").json()["readonly"]
    for bad in ("../pyproject.toml", "monet/app.py", "skill/monet/../../monet/auth.py", "CLAUDE.md"):
        assert client.get(f"/w/mari/api/manual/{bad}").status_code == 404, bad
    assert client.put("/w/mari/api/manual/skill/monet/SKILL.md", json={"text": "x"}).status_code == 405


def test_a_notes_source_written_in_the_docs_room_runs_nothing_and_waits_for_a_build(client, reg):
    door = f"/w/{reg['id']}/agent"
    assert client.post("/w/mari/api/projects", json={"name": "typed", "template": "starter"}).status_code == 200
    base = "/w/mari/api/p/typed/n/rod_foot"
    source = client.get(base).json()["source"]
    import hashlib
    was = hashlib.sha256(source.encode()).hexdigest()[:16]
    changed = source.replace('"""', '"""Typed in the Docs room. ', 1)
    out = client.put(f"{base}/source", json={"source": changed, "was": was})
    assert out.status_code == 200 and out.json()["saved"]
    assert client.get(base).json()["source"].startswith(changed[:40])
    assert client.get(base).json()["report"].get("waiting")                   # nothing was run: it waits for a build
    assert client.put(f"{base}/source", json={"source": source, "was": was}).status_code == 409      # stale
    assert client.put(f"{base}/source", json={"source": 7}).status_code == 400
    assert client.post(f"{door}/status", json={"project": "typed"}).status_code == 200
    assert client.delete("/w/mari/api/p/typed").status_code == 200


def test_a_folder_keeps_the_checks_and_the_agent_brings_in_only_what_is_missing(admin, client, reg):
    """kept: each Note's checks and the settings, as files, for the project's folder (and its repository). keep: the
    way back, for a folder that was cloned: a check the project lacks is added; one it has is never changed and never
    removed through the agent's door, whatever the folder says."""
    door = f"/w/{reg['id']}/agent"
    files = client.post(f"{door}/kept", json={"project": "starter"}).json()["files"]
    assert {"rod_foot.checks.json", "monet.json"} <= set(files)
    files = {name: files[name] for name in ("rod_foot.checks.json", "monet.json")}      # (other tests leave Notes of their own in starter)
    ids = [c["id"] for c in json.loads(files["rod_foot.checks.json"])["checks"]]
    assert client.post("/w/mari/api/projects", json={"name": "cloned"}).status_code == 200
    source = client.post(f"{door}/read_note", json={"project": "starter", "note": "rod_foot"}).json()["source"]
    client.post(f"{door}/write_note", json={"project": "cloned", "note": "rod_foot", "source": source})
    got = client.post(f"{door}/keep", json={"project": "cloned", "files": files}).json()
    assert got["added"] == {"rod_foot": ids} and got["left"] == {} and got["written"]
    assert client.post(f"{door}/keep", json={"project": "cloned", "files": files}).json()["added"] == {}       # once
    mine = json.loads(files["rod_foot.checks.json"])
    mine["checks"][0] = {**mine["checks"][0], "max": 1e9, "min": None}                     # loosened in the folder
    dropped = mine["checks"].pop(1)["id"]                                                  # and one taken out of it
    mine["checks"].append({"id": "new-one", "what": "volume_cm3", "min": 1, "why": "there is something"})
    got = client.post(f"{door}/keep", json={"project": "cloned", "files": {
        "rod_foot.checks.json": json.dumps(mine), "nope.checks.json": '{"checks": []}', "rod_foot.py": "x = 1",
        "monet.json": json.dumps({"printer": "bambu_x1c", "material": "petg", "owner": "somebody"})}}).json()
    assert got["added"] == {"rod_foot": ["new-one"]} and got["set"] == ["printer and material"]
    left = got["left"]
    assert any(ids[0] in why and "only the person changes a check" in why for why in left["rod_foot.checks.json"])
    assert any(dropped in why and "only the person removes a check" in why for why in left["rod_foot.checks.json"])
    assert "no Note nope" in left["nope.checks.json"][0] and "rod_foot.py" in left and "owner" in left["monet.json"][0]
    now = json.loads(client.post(f"{door}/kept", json={"project": "cloned"}).json()["files"]["rod_foot.checks.json"])["checks"]
    was = {c["id"]: c for c in json.loads(files["rod_foot.checks.json"])["checks"]}
    assert [c["id"] for c in now] == ids + ["new-one"]                                     # none gone
    assert all({k: v for k, v in c.items() if k != "by"} == {k: v for k, v in was[c["id"]].items() if k != "by"} for c in now[:-1])   # none changed
    assert json.loads(client.post(f"{door}/kept", json={"project": "cloned"}).json()["files"]["monet.json"])["material"] == "petg"
    assert client.delete("/w/mari/api/p/cloned").status_code == 200


def test_a_motion_study_by_the_person_and_by_the_agent(client, reg):
    h, w = f"/w/{reg['name']}/api/p/starter", f"/w/{reg['id']}/agent"
    got = client.put(f"{h}/studies/lock%20study", json={"study": {"of": "rod_foot", "length": 60, "section": {"axis": "X", "keys": [[0, 0.5]]}}}).json()
    assert got["studies"]["lock study"]["section"]["axis"] == "X"
    assert client.get(h).json()["studies"]["lock study"]["of"] == "rod_foot"
    assert client.put(f"{h}/studies/lock%20study", json={"study": {"length": 60, "view": {"style": "neon"}}}).status_code == 400
    r = client.post(f"{w}/animate", json={"project": "starter", "note": "rod_foot", "study": "lock study",
                                          "animation": {"length": 60, "visible": {"rod_foot": [[0, 1], [30, 0]]}}}).json()
    assert r["study"] == "lock study" and r["animation"]["visible"]["rod_foot"][1] == [30, 0.0]
    assert r["animation"]["section"]["axis"] == "X"          # what the agent left out stays as it was
    assert "lock study" not in client.delete(f"{h}/studies/lock%20study").json()["studies"]


def test_a_design_is_let_go_by_the_person_or_the_agent_but_the_main_only_by_the_person(client, reg):
    """Letting go of a design takes it out of what a save waits for. The agent may (with what only it uses), never
    the project's main: what a save checks is always the main design. The person may let go of the main too."""
    h, w = f"/w/{reg['name']}/api/p", f"/w/{reg['id']}/agent"
    assert client.post(f"{h[:-2]}/projects", json={"name": "went-through", "template": "mg400_rakis"}).status_code == 200
    assert client.put(f"/w/{reg['id']}/api/p/went-through/let-go", json={"notes": ["mg400"]}).status_code == 404      # the person's route
    assert client.put(f"{h}/went-through/let-go", json={"notes": ["rakis_common"]}).status_code == 409
    assert client.put(f"{h}/went-through/let-go", json={"notes": ["mg400_blocks"]}).json() == {"let_go": ["mg400_blocks"]}
    got = client.post(f"{w}/let_go", json={"project": "went-through", "notes": ["mg400"]}).json()
    assert got["let_go"] == ["mg400", "mg400_blocks", "mg400_mesh"]      # with what only it uses
    main = client.post(f"{w}/let_go", json={"project": "went-through", "notes": ["rakis"]})
    assert main.status_code == 403 and "only the person" in main.json()["error"]
    assert client.post(f"{w}/let_go", json={"project": "went-through", "notes": ["grid_pos_0"]}).status_code == 409    # rakis uses it
    rows = client.post(f"{w}/status", json={"project": "went-through"}).json()["notes"]
    assert sorted(n["name"] for n in rows if n.get("let_go")) == ["mg400", "mg400_blocks", "mg400_mesh"]
    assert client.post(f"{w}/let_go", json={"project": "went-through", "notes": ["mg400"], "back": True}).json()["let_go"] == ["mg400_blocks"]
    assert "rakis" in client.put(f"{h}/went-through/let-go", json={"notes": ["rakis"]}).json()["let_go"]          # the person may
    assert client.delete(f"{h}/went-through").status_code == 200


def test_the_agent_makes_a_project_of_a_design(client, reg, app):
    """Issue 12: as the person's ⇱. Named as the Note, its main; checks copied as they are (and at the agent's door
    still not changed); the project it came from as it was; written down in the log with what was made."""
    h, w = f"/w/{reg['name']}/api/p", f"/w/{reg['id']}/agent"
    assert client.post(f"{h[:-2]}/projects", json={"name": "two-machines", "template": "mg400_rakis"}).status_code == 200
    got = client.post(f"{w}/project_of", json={"project": "two-machines", "note": "mg400"}).json()
    assert got["project"] == "mg400" and set(got["notes"]) == {"mg400", "mg400_mesh"} and got["canvas"].endswith("#mg400/mg400")
    st = client.post(f"{w}/status", json={"project": "mg400"}).json()
    assert st["main"] == {"note": "mg400", "named": True} and st["version"] is None
    assert {n["state"] for n in st["notes"] if n["kind"] != "module"} == {"built"}
    kept = client.post(f"{w}/kept", json={"project": "mg400"}).json()["files"]
    assert json.loads(kept["mg400.checks.json"]) == json.loads(client.post(f"{w}/kept", json={"project": "two-machines"}).json()["files"]["mg400.checks.json"])
    assert client.post(f"{w}/project_of", json={"project": "two-machines", "note": "mg400"}).status_code == 409      # there is one already
    assert "mg400" in [n["name"] for n in client.post(f"{w}/status", json={"project": "two-machines"}).json()["notes"]]
    log = [json.loads(line) for line in (app.state.store.dir / "log.jsonl").read_text().splitlines()]
    assert any(e.get("tool") == "project_of" and e.get("made") == "mg400" for e in log)
    for name in ("mg400", "two-machines"):
        assert client.delete(f"{h}/{name}").status_code == 200


def test_the_circuit_and_the_board_of_a_note_at_both_doors(app, client, reg):
    """Electronics: the Schematic and PCB rooms read and write a Note's CIRCUIT, BOARD and COPPER at the person's door,
    with the sha they were read with; the agent has its own tools for the same, and neither door answers the other."""
    h, w = f"/w/{reg['name']}/api/p", f"/w/{reg['id']}/agent"
    assert client.post(f"{h[:-2]}/projects", json={"name": "lamp-board", "template": "blinker"}).status_code == 200
    n = f"{h}/lamp-board/n/blinker/electronics"
    got = client.get(n).json()
    assert got["facts"]["board"]["unrouted"] == 0 and got["facts"]["board"]["differs"] == [] and len(got["circuit"]["parts"]) == 15
    circuit = got["circuit"]
    circuit["parts"]["R2"]["value"] = "100k"
    put = client.put(n, json={"circuit": circuit, "was": got["sha"]})
    assert put.status_code == 200 and put.json()["sha"] != got["sha"]
    late = client.put(n, json={"circuit": circuit, "was": got["sha"]})      # another window, still at the old one
    assert late.status_code == 409 and late.json()["current"]["sha"] == put.json()["sha"]
    assert client.put(n, json={"circuit": {"parts": {"X1": {"kind": "teapot", "at": [0, 0]}}}}).status_code == 400
    rows = {r["name"]: r for r in client.get(f"{h}/lamp-board").json()["notes"]}
    assert rows["blinker"]["state"] == "built" and rows["blinker"]["circuit"] and rows["blinker"]["board"]      # a circuit is no shape
    # a circuit started in the canvas, and brought onto its board
    made = client.post(f"{h}/lamp-board/electronics", json={"name": "amp"})
    assert made.status_code == 200 and made.json()["circuit"] == {"parts": {}, "wires": [], "labels": []}
    assert client.post(f"{h}/lamp-board/electronics", json={"name": "amp"}).status_code == 409
    assert client.post(f"{h}/lamp-board/electronics", json={"name": "Amp 1"}).status_code == 400
    two = {"parts": {"R1": {"kind": "resistor", "at": [0, 0]}, "R2": {"kind": "resistor", "at": [10.16, 0]}}, "wires": [], "labels": []}
    sha = client.put(f"{h}/lamp-board/n/amp/electronics", json={"circuit": two, "was": made.json()["sha"]}).json()["sha"]
    synced = client.post(f"{h}/lamp-board/n/amp/electronics/sync", json={"was": sha}).json()
    assert synced["said"].startswith("2 parts put beside the board: R1, R2") and synced["circuit"]["parts"]["R1"]["footprint"] == "R0805"
    assert list(synced["board"]["parts"]) == ["R1", "R2"] and synced["facts"]["board"]["unrouted"] == 1 and synced["facts"]["board"]["differs"] == []
    # the agent's door: its own tools, by its key
    seen = client.post(f"{w}/electronics", json={"project": "lamp-board", "note": "blinker"}).json()
    assert seen["facts"]["circuit"]["netlist"]["B2"] == ["C1.2", "Q2.B", "R2.2"] and "circuit" not in seen and seen["canvas"].endswith("#lamp-board/blinker")
    whole = client.post(f"{w}/electronics", json={"project": "lamp-board", "note": "blinker", "whole": True}).json()
    board = whole["board"]
    board["parts"]["J1"]["at"] = [23, 22]
    wrote = client.post(f"{w}/write_electronics", json={"project": "lamp-board", "note": "blinker", "board": board}).json()
    assert wrote["written"] and wrote["facts"]["board"]["unrouted"] == 1      # the header left its track
    assert client.post(f"{w}/status", json={"project": "lamp-board"}).json()["notes"][1]["state"] == "stale"      # a board moved waits for a build
    assert client.post(f"{w}/write_electronics", json={"project": "lamp-board", "note": "blinker", "copper": {"nets": {"A": {"pads": ["R9.1"], "tracks": {"in7": []}}}}}).status_code == 400
    again = client.post(f"{w}/board_from_schematic", json={"project": "lamp-board", "note": "amp"}).json()
    assert again["said"].startswith("no new parts") and again["written"]
    with browser(app) as nobody:
        assert nobody.get(n).status_code == 401 and nobody.put(n, json={"circuit": two}).status_code == 401
        assert nobody.post(f"/w/{reg['id']}/api/p/lamp-board/n/amp/electronics/sync", json={}).status_code == 401      # the key opens no route of the person's
        assert nobody.post(f"/w/{reg['name']}/agent/electronics", json={"project": "lamp-board", "note": "blinker"}).status_code == 404
    assert client.delete(f"{h}/lamp-board").status_code == 200
