"""Workspaces and projects: the working files, in a folder on the server.

Every user has one workspace: a folder named by their id (not by their name, and not by
their agent key: the place where Notes are run can list these folders, and must learn
nothing from their names that opens a door).

    <storage>/<user id>/workspace.json
    <storage>/<user id>/<project>/
        monet.json                  printer, material
        <note>.py                   the Notes, as last sent
        <note>.checks.json          the checks (the user's)
        out/<note>/                 the current build: result.json, model.glb, faces.json, exports
        versions/0001/              a save: every source file, and for each Note that changed
                                    its <note>.glb and <note>.fingerprint.json; out/<note>/ what was
                                    built of it (result.json, exports), for the load check

A project goes out and comes in as an archive: a zip of all of that but out/, which is made again.

Nothing here runs a Note. The agent builds on its own computer (monet/build.py) and uploads what the build left
(accept_build); a build is current while every file it read is as it was (but for the Note's TAGS, JOINTS, GROUND
and TIPS, which are worked out again here from what the build left: monet/derive.py).

History is the user's own git, on their own computer: the agent commits there after
every successful save. A version here is what the viewer needs to compare and export.
"""
import hashlib
import io
import json
import math
import os
import secrets
import re
import shutil
import threading
import time
import zipfile
import zlib
from datetime import datetime, timezone
from pathlib import Path

from . import bom as boms, circuit as circuits, derive, feynman, joints, lights as lamps, materials, note as notes, pcb, runner, semmelweis

ID_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")
PROJECT_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,47}$")
EXPORTS = {"stl": "model/stl", "3mf": "model/3mf", "step": "model/step", "glb": "model/gltf-binary"}
ACTIONS = {"pause": ("hold",), "goto": ("to",)}    # the verbs of the timeline's action line and what each may say more
MAX_SOURCE = 200_000
MAX_ELECTRONICS = 1_500_000      # a Note with a circuit and a board in it (CIRCUIT, BOARD, COPPER): thousands of tracks, a row each
# what an electronics Note starts as, made in the canvas (Schematic room, New): an empty circuit and a small board
ELECTRONICS_TEMPLATE = '''"""
{name}: a circuit and its board.

Rules
- the board's pads are joined as the schematic says
"""
from monet import pcb

CIRCUIT = {{"parts": {{}}, "wires": [], "labels": []}}

BOARD = {{"outline": [[0, 0], [50, 0], [50, 30], [0, 30]], "thickness": 1.6, "layers": ["top", "bottom"], "footprints": {{}}, "parts": {{}}}}

COPPER = {{"nets": {{}}}}


def build():
    """The board with its holes, and a plain block on every part that has a body."""
    return pcb.build(BOARD)
'''
# The brief: the project in words, for whoever picks it up next (a person, or an agent on another computer with an
# hour of somebody's tokens): what it is, where its repository and its issues are, what is done, what comes next.
# One Markdown file beside the Notes; it travels with the folder, the archive and every saved version.
BRIEF = "PROJECT.md"
MAX_BRIEF = 64_000
BRIEF_TEMPLATE = """# {project}

What this is, in a paragraph: what it does, who it is for, what it is made of.

## Where it lives

- Repository: (the git address of this folder)
- Issues: (where the work is listed, for example https://github.com/OWNER/REPO/issues)
- Monet: {where}

## State

What exists and works today: which Notes are built and green, what was printed, bought or tried.

## Milestones

- [ ] the first one

## Next

The next things to do, the most useful first, each small enough for one sitting. Name the issue it belongs to.

1. …

## Log

Newest first. One entry a sitting: the date, who worked (a person, or an agent and its model), what was done,
what was left open.

## Working notes

What the next one needs and would not find in the Notes: decisions and why, dead ends, measurements, suppliers.
"""
# The project's other words: Markdown beside the Notes (its docs, its own skills for an agent: .claude/skills/x/SKILL.md),
# kept, edited and carried as the brief is. A path of at most four parts, each a plain name; never into what the server
# keeps of its own (versions, builds) or what a folder has that is no project (git, node_modules, attachments).
_SEG = r"[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}"
DOC_RE = re.compile(rf"^(?:(?:\.claude|{_SEG})/)?(?:{_SEG}/){{0,2}}{_SEG}\.md$")
NOT_DOCS = {"versions", "out", "attachments", "node_modules", ".git"}
MAX_DOCS = 200
MAX_DOCS_BYTES = 2_000_000
# A material of the project's own: a folder materials/<name>/ of files, kept, edited and carried as the docs are. Each
# part has one material (the canvas's Look card, else what its Note says, else the project's). Its files now: its
# look, shader.glsl (a surface function in GLSL, compiled by the canvas into the part's material: canvas/surface.js;
# GLSL and never JavaScript, so that it runs on the graphics card and never as the person in their page). Physical
# properties for simulations come later, as more files in the same folder.
MATERIAL_RE = re.compile(r"^materials/([a-z][a-z0-9_]{0,31})/(shader\.glsl)$")
MATERIAL_FILES = ("shader.glsl",)


def is_doc(rel: str) -> bool:
    rel = str(rel or "")
    return (bool(DOC_RE.match(rel)) and rel.split("/")[0] not in NOT_DOCS and ".." not in rel.split("/")) or bool(MATERIAL_RE.match(rel))


MAX_ARCHIVE = 100_000_000      # bytes of a project as an archive: of the zip, and of what it unpacks to
MAX_ARCHIVE_FILES = 5000
# what an archive of a project holds, and all that is taken from one that comes in: the Notes, their checks, the
# settings, and of every saved version the same and what was kept of each Note
_NOTE = r"[a-z][a-z0-9_]{0,47}"
ARCHIVED = re.compile(rf"^(versions/[0-9]{{4}}/)?({_NOTE}\.py|{_NOTE}\.checks\.json|monet\.json|PROJECT\.md)$"
                      rf"|^versions/[0-9]{{4}}/(meta\.json|{_NOTE}\.glb|{_NOTE}\.fingerprint\.json)$")



def archived(rel: str) -> bool:
    """Whether a path is one an archive of a project holds (and all that is taken from one that comes in): ARCHIVED,
    and the docs, of the project and of each saved version."""
    m = re.match(r"^versions/[0-9]{4}/(.+)$", rel)
    return bool(ARCHIVED.match(rel)) or is_doc(m.group(1) if m else rel)


def doc_paths(root: Path) -> list[str]:
    """The docs under a folder (a project's, or a saved version's), as paths from it: PROJECT.md first. Not through a
    link, not into what is no doc (NOT_DOCS, and folders beginning with a dot but .claude)."""
    out = []
    for here, dirs, files in os.walk(root):
        rel = Path(here).relative_to(root)
        depth = len(rel.parts)
        dirs[:] = sorted(d for d in dirs if depth < 3 and not (Path(here) / d).is_symlink()
                         and (not d.startswith(".") or (d == ".claude" and depth == 0)) and not (depth == 0 and d in NOT_DOCS))
        for f in sorted(files):
            path = (rel / f).as_posix()
            if is_doc(path) and not (Path(here) / f).is_symlink():
                out.append(path)
    return sorted(out, key=lambda d: (d != BRIEF, d.count("/"), d.lower()))


_locks: dict[str, threading.RLock] = {}
_locks_guard = threading.Lock()
# how far the joints of a Note are being worked out again (its sweeps), by "<dir>/<note>": {"done": 0…1, "since"}.
# Read without any lock: the canvas asks it while it waits for the Note, whose lock the working out holds.
_checking: dict[str, dict] = {}
_times_guard = threading.Lock()


class Problem(Exception):
    """Something the caller did that cannot be done. The message is for them."""

    def __init__(self, message: str, status: int = 400, **extra):
        super().__init__(message)
        self.status = status
        self.extra = extra      # more for the caller beside the words: what a doc is now, when it was changed meanwhile


def sha(text: str) -> str:
    """Which text a doc was: what the canvas says it wrote over, so another's change meanwhile is not lost unasked."""
    return hashlib.sha256(str(text).encode("utf-8")).hexdigest()[:16]


def now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


_solid_cache: dict = {}
_mesh_cache: dict = {}
_facts_cache: dict = {}
_electronics_cache: dict = {}      # what is said of a circuit and a board, by what they are


def _mesh(out_dir: Path) -> tuple:
    """(verts, tris, faces.json) of a build's preview: read once, kept while it is."""
    glb = out_dir / "model.glb"
    key = (str(out_dir), glb.stat().st_mtime_ns)
    if key not in _mesh_cache:
        from . import render
        verts, tris, _ = render.load(glb)
        if len(_mesh_cache) > 8:
            _mesh_cache.clear()
        _mesh_cache[key] = (verts, tris, json.loads((out_dir / "faces.json").read_text()))
    return _mesh_cache[key]


def _shapes(out_dir: Path) -> dict:
    """The parts of a build as closed meshes, for asking what overlaps: read from its preview, kept while it is."""
    glb = out_dir / "model.glb"
    key = (str(out_dir), glb.stat().st_mtime_ns)
    if key not in _solid_cache:
        verts, tris, geo = _mesh(out_dir)
        if len(_solid_cache) > 8:
            _solid_cache.clear()
        _solid_cache[key] = joints.solids(verts, tris, geo["parts"])
    return _solid_cache[key]


def _sha(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


# what an upload of a build may carry, each by its name
BUILT = re.compile(r"^(result\.json|faces\.json|model\.(glb|stl|3mf|step))$")
DEP = re.compile(rf"^{_NOTE}\.py$")
# what result.json has to say for the server to read it
FINGERPRINT = ("volume", "area", "bbox", "com", "solids", "faces")


def build_files(data: bytes) -> dict:
    """The files of an uploaded build, read from its zip into memory: by their names, which must be those a build
    has (BUILT), at the top of the zip. Nothing in it says where a file goes."""
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as z:
            files = [i for i in z.infolist() if not i.is_dir()]
            unknown = sorted(i.filename for i in files if not BUILT.match(i.filename))
            if unknown:
                raise Problem(f"not part of a build: {', '.join(unknown[:5])}")
            if sum(i.file_size for i in files) > MAX_ARCHIVE:
                raise Problem(f"that build unpacks to more than {MAX_ARCHIVE // 1_000_000} MB", 413)
            return {i.filename: z.read(i) for i in files}
    except (zipfile.BadZipFile, zlib.error, EOFError, RuntimeError, NotImplementedError):
        raise Problem("that is not a zip that can be read")


def _build_problem(name: str, files: dict) -> dict:
    """The result.json of an upload, if it is one the server can read; else why not (a Problem)."""
    if "result.json" not in files:
        raise Problem("a build carries result.json (and, built, faces.json and model.glb)")
    unknown = sorted(k for k in files if not BUILT.match(k))
    if unknown:
        raise Problem(f"not part of a build: {', '.join(unknown[:5])}")
    try:
        r = json.loads(files["result.json"].decode("utf-8"))
        geo = json.loads(files["faces.json"].decode("utf-8")) if "faces.json" in files else None
    except ValueError:
        raise Problem("result.json or faces.json of that build cannot be read")
    if not isinstance(r, dict) or r.get("note") != name or not isinstance(r.get("ok"), bool):
        raise Problem(f"that result.json is not of a build of {name}")
    deps = r.get("deps")
    if not isinstance(deps, dict) or f"{name}.py" not in deps or not all(DEP.match(str(k)) and isinstance(v, str) for k, v in deps.items()):
        raise Problem("that result.json does not say what the build read (deps)")
    if r["ok"]:
        fp, glb = r.get("fingerprint"), files.get("model.glb", b"")
        good = isinstance(fp, dict) and all(k in fp for k in FINGERPRINT) and isinstance(r.get("tags"), dict) \
            and isinstance(r.get("parts"), list) and isinstance(r.get("literals"), str) \
            and isinstance(geo, dict) and all(isinstance(geo.get(k), list) for k in ("faces", "parts"))
        if not good:
            raise Problem("that build is missing what a build has: fingerprint, tags, parts, literals, faces.json")
        if glb[:4] != b"glTF":
            raise Problem("model.glb of that build is not a GLB")
        try:
            r["snaps"] = derive.clean_snaps(r.get("snaps"))
        except ValueError as e:
            raise Problem(f"the snap points of that build: {e}")
        num = lambda v: isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)
        keep = r.get("keepouts")
        if keep is not None and not (isinstance(keep, list) and all(isinstance(k, str) and len(k) <= 200 for k in keep)):
            raise Problem("the keepouts of that build are not a list of part names")
        pieces = r.get("pieces")
        if pieces is not None and not (isinstance(pieces, list) and 0 < len(pieces) <= 500 and all(
                isinstance(q, dict) and isinstance(q.get("name"), str) and num(q.get("volume")) and isinstance(q.get("solids"), int)
                and isinstance(q.get("bbox"), list) and len(q["bbox"]) == 6 and all(num(x) for x in q["bbox"]) for q in pieces)):
            raise Problem("the pieces of that build are not what a build says of its pieces")
    return r


def clean_timeline(animation) -> dict:
    """An animation's timeline as Monet keeps it: {fps, length, tracks: {joint: [[frame, value], …]}, lights: {light,
    room or haze: [[frame, level 0…1], …]}, actions: [{frame, do: pause|goto, to, hold}], patterns}, frames whole and
    within 0…length (an action from 1: playing starts at 0). A Problem says what is wrong."""
    if not isinstance(animation, dict):
        raise Problem("an animation is {fps, length, tracks}")
    fps, length, tracks = animation.get("fps", 30), animation.get("length", 120), animation.get("tracks") or {}
    if not (isinstance(fps, int) and 1 <= fps <= 120):
        raise Problem("fps is a whole number from 1 to 120")
    if not (isinstance(length, int) and 1 <= length <= 100_000):
        raise Problem("length is a whole number of frames from 1 to 100000")
    if not isinstance(tracks, dict) or len(tracks) > 200:
        raise Problem("tracks are {joint: [[frame, value], …]}, at most 200 of them")
    clean = {"fps": fps, "length": length, "tracks": {}}
    for joint, keys in tracks.items():
        if not re.match(r"^[A-Za-z0-9_.-]{1,80}$", str(joint)):
            raise Problem(f"{joint!r} is not the name of a joint")
        if not isinstance(keys, list) or len(keys) > 5000:
            raise Problem(f"{joint}: the keys are a list of [frame, value], at most 5000")
        kept = {}
        for k in keys:
            ok = isinstance(k, list) and len(k) == 2 and isinstance(k[0], int) and not isinstance(k[0], bool) \
                and isinstance(k[1], (int, float)) and not isinstance(k[1], bool) and math.isfinite(k[1])
            if not ok or not 0 <= k[0] <= length:
                raise Problem(f"{joint}: a key is [frame, value], the frame whole and from 0 to {length}")
            kept[k[0]] = float(k[1])
        if kept:
            clean["tracks"][str(joint)] = [[f, kept[f]] for f in sorted(kept)]
    lights = animation.get("lights") or {}
    if not isinstance(lights, dict) or len(lights) > 40:
        raise Problem("lights are {light: [[frame, level], …]}, levels from 0 to 1, at most 40 of them (room and haze among them)")
    for light, keys in lights.items():
        if not lamps.NAME.match(str(light)):
            raise Problem(f"{light!r} is not the name of a light (or room, or haze)")
        if not isinstance(keys, list) or len(keys) > 5000:
            raise Problem(f"{light}: the keys are a list of [frame, level], at most 5000")
        kept = {}
        for k in keys:
            ok = isinstance(k, list) and len(k) == 2 and isinstance(k[0], int) and not isinstance(k[0], bool) \
                and isinstance(k[1], (int, float)) and not isinstance(k[1], bool) and 0 <= k[1] <= 1
            if not ok or not 0 <= k[0] <= length:
                raise Problem(f"{light}: a key is [frame, level], the frame whole from 0 to {length}, the level from 0 to 1")
            kept[k[0]] = float(k[1])
        if kept:
            clean.setdefault("lights", {})[str(light)] = [[f, kept[f]] for f in sorted(kept)]
    actions = animation.get("actions") or []
    if not isinstance(actions, list) or len(actions) > 500:
        raise Problem("actions are a list of {frame, do}, at most 500")
    acts = {}
    for a in actions:
        whole = lambda v: isinstance(v, int) and not isinstance(v, bool)
        if not isinstance(a, dict) or a.get("do") not in ACTIONS or not whole(a.get("frame")) or not 1 <= a["frame"] <= length:
            raise Problem(f"an action is {{frame, do}}: do is {' or '.join(ACTIONS)}, the frame whole and from 1 to {length}")
        if set(a) - {"frame", "do", *ACTIONS[a["do"]]}:
            raise Problem(f"a {a['do']} has only {', '.join(['frame', 'do', *ACTIONS[a['do']]])}")
        if a["frame"] in acts:
            raise Problem(f"two actions at frame {a['frame']}: one to a frame")
        one = {"frame": a["frame"], "do": a["do"]}
        if a["do"] == "goto":
            if not whole(a.get("to")) or not 0 <= a["to"] <= length or a["to"] == a["frame"]:
                raise Problem(f"a goto at {a['frame']} has `to`: a whole frame from 0 to {length}, not its own")
            one["to"] = a["to"]
        if "hold" in a:
            h = a["hold"]
            if isinstance(h, bool) or not isinstance(h, (int, float)) or not 0 <= h <= 10:
                raise Problem("a pause holds a video from 0 to 10 seconds")
            if h:
                one["hold"] = float(h)
        acts[a["frame"]] = one
    if acts:
        clean["actions"] = [acts[f] for f in sorted(acts)]
    # what the pixels of a light play over time (lights.PATTERNS): a key holds until the next one
    patterns = animation.get("patterns") or {}
    if not isinstance(patterns, dict) or len(patterns) > 16:
        raise Problem("patterns are {light: [[frame, {kind, …}], …]}, at most 16 lights")
    for light, keys in patterns.items():
        if not lamps.NAME.match(str(light)) or light in lamps.SCENE:
            raise Problem(f"{light!r} is not the name of a pixels light")
        if not isinstance(keys, list) or len(keys) > 2000:
            raise Problem(f"{light}: the patterns are a list of [frame, {{kind, …}}], at most 2000")
        got = {}
        for k in keys:
            if not (isinstance(k, (list, tuple)) and len(k) == 2 and isinstance(k[0], int) and not isinstance(k[0], bool)
                    and 0 <= k[0] <= length):
                raise Problem(f"{light}: a pattern key is [frame, {{kind, …}}], the frame whole from 0 to {length}")
            try:
                got[k[0]] = lamps.pattern(k[1])
            except ValueError as e:
                raise Problem(f"{light} at frame {k[0]}: {e}") from None
        if got:
            clean.setdefault("patterns", {})[str(light)] = [[f, got[f]] for f in sorted(got)]
    return clean


STUDY_NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9 _.-]{0,47}$")
STUDY_ID = re.compile(r"^[0-9a-f]{16}$")      # a study's own id: it stays when the study is renamed (a share link holds it)
PART_NAME = re.compile(r"^[A-Za-z0-9_./-]{1,120}$")
STYLES = ("rendered", "shaded", "hidden")


def _keyed(what: str, keys, length: int, value, most: int = 5000) -> list:
    """[[frame, value], …] in order, one to a frame, each value as `value` takes it (None where it is not one)."""
    if not isinstance(keys, list) or len(keys) > most:
        raise Problem(f"{what}: the keys are a list of [frame, value], at most {most}")
    got = {}
    for k in keys:
        v = value(k[1]) if isinstance(k, (list, tuple)) and len(k) == 2 else None
        if v is None or not (isinstance(k[0], int) and not isinstance(k[0], bool) and 0 <= k[0] <= length):
            raise Problem(f"{what}: a key is [frame, value], the frame whole and from 0 to {length}")
        got[k[0]] = v
    return [[f, got[f]] for f in sorted(got)]


def _number(lo: float, hi: float):
    return lambda v: float(v) if isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) and lo <= v <= hi else None


def _view(v):
    """A camera as a study keys it: {proj: persp|ortho, p: position, t: what it looks at, u: up, z: zoom, fov}."""
    vec = lambda x: [float(a) for a in x] if isinstance(x, list) and len(x) == 3 and all(
        isinstance(a, (int, float)) and not isinstance(a, bool) and math.isfinite(a) and abs(a) < 1e7 for a in x) else None
    if not isinstance(v, dict) or v.get("proj", "persp") not in ("persp", "ortho"):
        return None
    p, t, u = vec(v.get("p")), vec(v.get("t")), vec(v.get("u", [0, 0, 1]))
    z, fov = _number(1e-4, 1e4)(v.get("z", 1)), _number(5, 120)(v.get("fov", 35))
    if None in (p, t, u, z, fov) or not any(u):
        return None
    return {"proj": v.get("proj", "persp"), "p": p, "t": t, "u": u, "z": z, "fov": fov}


def clean_study(study) -> dict:
    """A motion study as Monet keeps it: a timeline (clean_timeline) of the assembly `of`, and what the view does on it:
    the camera keyed ({proj, p, t, u, z, fov}), a section along an axis with its position keyed (0…1 across the part),
    parts shown or hidden (1, 0: held from key to key), parts see-through (opacity 1 … 0.05: straight between keys),
    and the style and edges it is seen in."""
    if not isinstance(study, dict):
        raise Problem("a study is {of, fps, length, tracks, camera, section, visible, clear, view}")
    clean = clean_timeline(study)
    length = clean["length"]
    of = study.get("of")
    if of is not None:
        if not re.match(rf"^{_NOTE}$", str(of)):
            raise Problem(f"of: {of!r} is not the name of a Note")
        clean["of"] = of
    if study.get("camera"):
        clean["camera"] = _keyed("camera", study["camera"], length, _view, 2000)
    section = study.get("section")
    if section:
        if not isinstance(section, dict) or section.get("axis", "Z") not in ("X", "Y", "Z") or not isinstance(section.get("flip", False), bool):
            raise Problem("section is {axis: X|Y|Z, flip, keys: [[frame, 0…1], …]}")
        clean["section"] = {"axis": section.get("axis", "Z"), "flip": section.get("flip", False),
                            "keys": _keyed("section", section.get("keys") or [], length, _number(0, 1))}
    for field, value, what in (("visible", lambda v: float(v) if v in (0, 1) and not isinstance(v, bool) else None, "1 shown, 0 hidden"),
                               ("clear", _number(0.05, 1), "the opacity, from 1 down to 0.05")):
        lines = study.get(field) or {}
        if not isinstance(lines, dict) or len(lines) > 500:
            raise Problem(f"{field} is {{part: [[frame, value], …]}} ({what}), at most 500 parts")
        for part, keys in lines.items():
            if not PART_NAME.match(str(part)):
                raise Problem(f"{field}: {part!r} is not the name of a part")
            got = _keyed(f"{field} of {part}", keys, length, value)
            if got:
                clean.setdefault(field, {})[str(part)] = got
    view = study.get("view")
    if view:
        if not isinstance(view, dict) or view.get("style", "rendered") not in STYLES or not isinstance(view.get("edges", True), bool) or set(view) - {"style", "edges"}:
            raise Problem(f"view is {{style: {'|'.join(STYLES)}, edges: true|false}}")
        clean["view"] = dict(view)
    if STUDY_ID.match(str(study.get("id") or "")):
        clean["id"] = study["id"]
    return clean


class Workspaces:
    def __init__(self, storage: str | Path, templates: str | Path, profiles: str | Path):
        self.storage = Path(storage).resolve()
        self.storage.mkdir(parents=True, exist_ok=True)
        self.templates = Path(templates)
        self.profiles = Path(profiles)
        self._guard = threading.Lock()

    def of(self, user_id: str, name: str = "") -> "Workspace":
        """The workspace of a user: made, with a copy of every template in it, the first time it is asked for."""
        if not ID_RE.match(user_id or ""):
            raise Problem("no such workspace", 404)
        with self._guard:
            fresh = not (self.storage / user_id).is_dir()
            if fresh:
                (self.storage / user_id).mkdir()
                Workspace(self, user_id).write_meta({"name": str(name or "").strip()[:80], "createdAt": now()})
        ws = Workspace(self, user_id)
        if fresh:
            for template in self.template_names():
                ws.create_project(template, template)
        return ws

    def get(self, user_id: str) -> "Workspace | None":
        if not ID_RE.match(user_id or "") or not (self.storage / user_id).is_dir():
            return None
        return Workspace(self, user_id)

    def template_names(self) -> list[str]:
        return sorted(p.name for p in self.templates.iterdir() if p.is_dir() and PROJECT_RE.match(p.name)) if self.templates.is_dir() else []

    def profile(self, kind: str, name: str) -> dict | None:
        f = self.profiles / kind / f"{name}.json"
        return json.loads(f.read_text()) if re.match(r"^[a-z0-9_]+$", name or "") and f.exists() else None

    def profile_names(self, kind: str) -> list[str]:
        """The printers or materials there are profiles of: profiles/<kind>/<name>.json."""
        return sorted(f.stem for f in (self.profiles / kind).glob("*.json") if re.match(r"^[a-z0-9_]+$", f.stem))

    def profiles_of(self, kind: str) -> dict:
        return {n: self.profile(kind, n) for n in self.profile_names(kind)}

    def monet_materials(self) -> dict:
        """Monet's own materials, the same for everybody and read only: {name: {"name", "files", "profile"}}. Each is a
        profile (profiles/materials/<name>.json: density, max_temp_c, printed) and its look (<name>/shader.glsl)."""
        out = {}
        for name, profile in self.profiles_of("materials").items():
            files = {f: (self.profiles / "materials" / name / f).read_text(encoding="utf-8")
                     for f in MATERIAL_FILES if (self.profiles / "materials" / name / f).is_file()}
            out[name] = {"name": (profile or {}).get("name", name), "files": files, "profile": profile}
        return out


class Workspace:
    def __init__(self, all_: Workspaces, wid: str):
        self.all, self.id = all_, wid
        self.dir = all_.storage / wid

    @property
    def meta(self) -> dict:
        f = self.dir / "workspace.json"
        return json.loads(f.read_text()) if f.exists() else {}

    def write_meta(self, meta: dict) -> None:
        (self.dir / "workspace.json").write_text(json.dumps(meta, indent=1))

    def projects(self) -> list[str]:
        return sorted(p.name for p in self.dir.iterdir() if p.is_dir() and PROJECT_RE.match(p.name))

    def project(self, name: str) -> "Project":
        if not PROJECT_RE.match(name or "") or not (self.dir / name).is_dir():
            raise Problem(f"no project {name!r}; there are: {', '.join(self.projects()) or 'none yet'}", 404)
        return Project(self, name)

    def create_project(self, name: str, template: str = "", printer: str = "", material: str = "") -> "Project":
        if not PROJECT_RE.match(name or ""):
            raise Problem("a project name is lowercase letters, digits, dashes or underscores")
        for kind, value in (("printers", printer), ("materials", material)):
            if value and value not in self.all.profile_names(kind):
                raise Problem(f"no {kind[:-1]} {value!r}; there are: {', '.join(self.all.profile_names(kind))}", 404)
        target = self.dir / name
        if target.exists():
            raise Problem(f"there is already a project {name!r}", 409)
        if template:
            if template not in self.all.template_names():
                raise Problem(f"no template {template!r}; there are: {', '.join(self.all.template_names())}", 404)
            # with what Monet built of its own templates when its image was made (monet/prebuild.py): they open built
            shutil.copytree(self.all.templates / template, target,
                            ignore=shutil.ignore_patterns("_*", "versions", "__pycache__", ".*"))
        else:
            target.mkdir()
        if not (target / "monet.json").exists():
            (target / "monet.json").write_text(json.dumps({"printer": "bambu_x1c", "material": "pla"}, indent=1) + "\n")
        p = Project(self, name)
        if printer or material:
            p.set_profile(printer or None, material or None)
        return p

    def listing(self) -> list[dict]:
        """The projects, each with what tells it from the others: how many Notes, the last saved version and when."""
        out = []
        for name in self.projects():
            p = Project(self, name)
            head = p.head()
            out.append({"name": name, "notes": len(p.note_names()), "version": head["n"] if head else None, "saved": head["at"] if head else None})
        return out

    def delete_project(self, name: str) -> None:
        """The project and every saved version of it, gone from the server. The user's door only."""
        p = self.project(name)
        with p.lock:
            gone = self.dir / f".deleted-{name}-{time.time_ns()}"
            p.dir.rename(gone)      # from here on it is no project; then its files go
            shutil.rmtree(gone, ignore_errors=True)

    def project_of(self, source: str, top: str, name: str = "") -> "Project":
        """A design of a project made a project of its own (the user's door only: checks go with it): the Note `top`,
        which becomes its main (the new project is named as it is), and every file it uses, by imports, PLACED and
        what its builds read, with their checks, their current builds, their animations and the looks. The source
        project is left as it was; saved versions stay there (the new one starts with none)."""
        src = self.project(source)
        name = name or top
        if not notes.NAME_RE.match(top or "") or top not in src.files():
            raise Problem(f"no Note {top!r} in {source}", 404)
        if not PROJECT_RE.match(name):
            raise Problem("a project name is lowercase letters, digits, dashes or underscores")
        if name.replace("-", "_") != top:
            raise Problem(f"the project is named as its main Note: {top}")
        target = self.dir / name
        if target.exists():
            raise Problem(f"there is already a project {name!r}", 409)
        with src.lock:
            uses = {r["name"]: r.get("uses", []) for r in src.status()["notes"]}
            take, todo = set(), [top]
            while todo:      # what it uses, and what that uses; and every file a build of one of them read
                n = todo.pop()
                if n in take or n not in uses:
                    continue
                take.add(n)
                todo.extend(uses[n])
                todo.extend(f[:-3] for f in ((src.cached(n) or {}).get("deps") or {}) if f.endswith(".py") and DEP.match(f))
            coming = self.dir / f".incoming-{name}-{time.time_ns()}"
            try:
                (coming / "out").mkdir(parents=True)
                for n in sorted(take):
                    for f in (f"{n}.py", f"{n}.checks.json"):
                        if (src.dir / f).is_file():
                            shutil.copy2(src.dir / f, coming / f)
                    if (src.out / n).is_dir():
                        shutil.copytree(src.out / n, coming / "out" / n)
                times = {n: t for n, t in src.took().items() if n in take}
                (coming / "out" / ".times.json").write_text(json.dumps(times, indent=1))
                settings = src.settings
                kept = {k: settings[k] for k in ("printer", "material", "looks") if k in settings}
                studies = {n: s for n, s in src.studies().items() if s.get("of", n) in take}
                if studies:
                    kept["studies"] = studies
                (coming / "monet.json").write_text(json.dumps(kept, indent=1) + "\n")
                try:
                    coming.rename(target)      # there whole, or not at all
                except OSError:
                    raise Problem(f"there is already a project {name!r}", 409)
            finally:
                shutil.rmtree(coming, ignore_errors=True)
        p = Project(self, name)
        p.touch()
        return p

    def import_project(self, name: str, data: bytes) -> tuple["Project", int]:
        """A project from an archive, as Project.archive() makes them: (the project, how many files of the zip were
        left out). Only what an archive holds is taken, by its name, and written here under that name: nothing in a
        zip says where a file goes. The user's door only: the checks in it become the checks."""
        if not PROJECT_RE.match(name or ""):
            raise Problem("a project name is lowercase letters, digits, dashes or underscores")
        target = self.dir / name
        if target.exists():
            raise Problem(f"there is already a project {name!r}: give this one another name", 409)
        try:
            with zipfile.ZipFile(io.BytesIO(data)) as z:
                files = [i for i in z.infolist() if not i.is_dir() and not i.filename.startswith("__MACOSX/")]
                # zipped as a folder (as Download does) or as what is in it
                tops = {i.filename.split("/")[0] for i in files}
                folder = f"{tops.pop()}/" if len(tops) == 1 and all("/" in i.filename for i in files) else ""
                take = {i.filename[len(folder):]: i for i in files if archived(i.filename[len(folder):])}
                if len(take) > MAX_ARCHIVE_FILES or sum(i.file_size for i in take.values()) > MAX_ARCHIVE:
                    raise Problem(f"that archive unpacks to more than a project may be ({MAX_ARCHIVE // 1_000_000} MB)", 413)
                got = {rel: z.read(i) for rel, i in take.items()}
        except (zipfile.BadZipFile, zlib.error, EOFError, RuntimeError, NotImplementedError):
            raise Problem("that is not a zip that can be read")
        if not any(not rel.startswith("versions/") and not is_doc(rel) for rel in got):      # words alone are no project
            raise Problem("there is nothing of a project in that archive: no Notes, no monet.json")
        docs = {}
        for rel, raw in got.items():
            if rel.endswith(".glb"):
                continue
            try:
                text = raw.decode("utf-8")
                docs[rel] = json.loads(text) if rel.endswith(".json") else text
            except ValueError:
                raise Problem(f"{rel} in that archive cannot be read")
            if rel.endswith(".json") and not isinstance(docs[rel], dict):
                raise Problem(f"{rel} in that archive is not what Monet writes there")
            if rel.endswith(".py") and "/" not in rel and len(text) > MAX_SOURCE:
                raise Problem(f"{rel} is too long for a Note")
            if rel.endswith(".md") and len(raw) > MAX_BRIEF:
                raise Problem(f"{rel} is too long for a brief or a doc ({MAX_BRIEF // 1000} kB)")
        # a saved version is whole or it is refused: what it says of each Note has to be in the archive too
        for n in sorted({rel.split("/")[1] for rel in got if rel.startswith("versions/") and not is_doc(rel)}):
            meta = docs.get(f"versions/{n}/meta.json") or {}
            kept = meta.get("notes")
            whole = meta.get("n") == int(n) and isinstance(meta.get("at"), str) and isinstance(meta.get("message"), str) and isinstance(kept, dict) and all(
                isinstance(v, dict) and isinstance(v.get("v"), int)
                and {"fingerprint", "tags", "libs"} <= set(docs.get(f"versions/{v['v']:04d}/{k}.fingerprint.json") or {})
                and (v["v"] != int(n) or f"versions/{n}/{k}.glb" in got) for k, v in kept.items())
            if not whole:
                raise Problem(f"version {int(n)} in that archive is not whole: it is not an archive Monet made")
        coming = self.dir / f".incoming-{name}-{time.time_ns()}"
        try:
            for rel, raw in got.items():
                (coming / rel).parent.mkdir(parents=True, exist_ok=True)
                (coming / rel).write_bytes(raw)
            if "monet.json" not in got:
                (coming / "monet.json").write_text(json.dumps({"printer": "bambu_x1c", "material": "pla"}, indent=1) + "\n")
            try:
                coming.rename(target)      # there whole, or not at all
            except OSError:
                raise Problem(f"there is already a project {name!r}: give this one another name", 409)
        finally:
            shutil.rmtree(coming, ignore_errors=True)
        return Project(self, name), len(files) - len(take)


def main_of(rows: list, project: str = "") -> dict | None:
    """The project's main assembly, from status rows (with their `uses`): the Note named as the project is (`orb` in
    the project orb; a dash in the project's name is an underscore in the Note's), or until there is one, the top
    Note (nothing uses it) with the most under it, assemblies first. {"note", "named"}: named is False for a guess."""
    kind = {r["name"]: r["kind"] for r in rows}
    own = project.replace("-", "_")
    if kind.get(own) in ("note", "assembly"):
        return {"note": own, "named": True}
    uses = {r["name"]: r.get("uses", []) for r in rows}
    used = {u for us in uses.values() for u in us}

    def under(name: str) -> int:
        seen, todo = set(), list(uses.get(name, []))
        while todo:
            n = todo.pop()
            if n not in seen and kind.get(n) != "module":
                seen.add(n)
                todo.extend(uses.get(n, []))
        return len(seen)
    tops = [r["name"] for r in rows if r["kind"] != "module" and r["name"] not in used]
    if not tops:
        return None
    best = max(tops, key=lambda n: (kind[n] == "assembly", under(n)))      # a tie: the first by name
    return {"note": best, "named": False}


class Project:
    def __init__(self, ws: Workspace, name: str):
        self.ws, self.name = ws, name
        self.dir = ws.dir / name
        self.out = self.dir / "out"
        self.vdir = self.dir / "versions"
        with _locks_guard:
            self.lock = _locks.setdefault(str(self.dir), threading.RLock())

    # ---- settings ----------------------------------------------------------------
    @property
    def settings(self) -> dict:
        f = self.dir / "monet.json"
        return json.loads(f.read_text()) if f.exists() else {}

    @property
    def printer(self) -> dict | None:
        return self.ws.all.profile("printers", self.settings.get("printer", ""))

    @property
    def material(self) -> dict | None:
        return self.ws.all.profile("materials", self.settings.get("material", ""))

    def set_profile(self, printer: str | None = None, material: str | None = None) -> dict:
        """The project's printer and the material its parts are made of unless a Note says otherwise (MATERIAL,
        MATERIALS): profiles/printers and profiles/materials. None leaves one as it is."""
        for kind, value in (("printers", printer), ("materials", material)):
            if value is not None and value not in self.ws.all.profile_names(kind):
                raise Problem(f"no {kind[:-1]} {value!r}; there are: {', '.join(self.ws.all.profile_names(kind))}")
        with self.lock:
            settings = self.settings
            if printer is not None:
                settings["printer"] = printer
            if material is not None:
                settings["material"] = material
            (self.dir / "monet.json").write_text(json.dumps(settings, indent=1) + "\n")
            self.touch()
            return {"printer": settings.get("printer"), "material": settings.get("material"),
                    "printer_profile": self.printer, "material_profile": self.material}

    def set_look(self, names: list, material: str | None = None, color: str | None = "") -> dict:
        """What Notes (or the parts of an assembly, by name) are made of and their colour: the part's one material,
        Monet's or the project's own (its look is how the canvas renders it, its profile what it weighs: it goes before
        the Note's MATERIAL and MATERIALS). color None goes back to the material's own; "" leaves it as it is."""
        if material is not None and material not in self.material_names():
            raise Problem(f"no material {material!r}; there are: {', '.join(sorted(self.material_names()))}")
        if color and not re.match(r"^#[0-9a-fA-F]{6}$", color):
            raise Problem("a colour is #rrggbb")
        with self.lock:
            settings = self.settings
            looks = settings.setdefault("looks", {})
            for name in names:
                if not re.match(r"^[A-Za-z0-9_./-]{1,80}$", str(name)):
                    raise Problem(f"{name!r} is not the name of a Note or a part")
                entry = dict(looks.get(name, {}))
                if material is not None:
                    entry["material"] = material
                if color is None:
                    entry.pop("color", None)
                elif color:
                    entry["color"] = color.lower()
                looks[name] = entry
            (self.dir / "monet.json").write_text(json.dumps(settings, indent=1) + "\n")
            self.touch()
            return looks

    # ---- designs let go ----------------------------------------------------------
    def _uses(self, sources: dict | None = None, parsed: dict | None = None) -> dict:
        """What each file uses: the files it imports and the Notes its PLACED puts at its snap points (read, never run)."""
        sources = sources if sources is not None else {n: self.read(n) for n in self.files()}
        out = {}
        for name, src in sources.items():
            d = (parsed or {}).get(name) or notes.parse(src)
            placed = (d.get("placed") or {}) if d["is_note"] else {}
            got = notes.imports(src) | {p.get("note") for p in placed.values() if isinstance(p, dict)}
            out[name] = got & (set(sources) - {name})
        return out

    def _let_go(self, uses: dict) -> set:
        """The files let go of (monet.json `let_go`) that nothing kept reaches: by its uses, or by what its last build
        read. One that a kept Note has come to use again is back by that alone, so a version is never without it."""
        listed = set(self.settings.get("let_go") or []) & set(uses)
        reach = {n: set(u) | ({f[:-3] for f in ((self.cached(n) or {}).get("deps") or {}) if DEP.match(f)} & set(uses)) - {n}
                 for n, u in uses.items()}
        seen, todo = set(), [n for n in uses if n not in listed]
        while todo:
            n = todo.pop()
            if n not in seen:
                seen.add(n)
                todo.extend(reach.get(n, ()))
        return listed - seen

    def let_go(self) -> list[str]:
        return sorted(self._let_go(self._uses()))

    def set_let_go(self, names, gone: bool = True, by: str = "user", whole: bool = False) -> dict:
        """Designs gone through, let go of (gone), or brought back. A Note let go is not built, saving does not wait for
        it and its checks, and the versions saved after it do not have it (the ones before keep it; its file stays in
        the draft and in the folder). Refused while a Note that is kept uses one, so what is kept is checked as before;
        what one brought back uses comes back with it. whole: with what only they use (`let_go_with`). The agent
        (by="agent") may do it too, but never to the project's main: there is always a design that a save checks."""
        names = {str(n) for n in names or []}
        with self.lock:
            uses = self._uses()
            unknown = sorted(names - set(uses))
            if not names or unknown:
                raise Problem(f"no Note {', '.join(map(repr, unknown))} in {self.name}" if unknown else "name the Notes to let go of or bring back", 404 if unknown else 400)
            now = self._let_go(uses)
            if gone:
                main = (self.status()["main"] or {}).get("note")
                if whole:
                    names = self._with(uses, now, names, main)
                if by == "agent" and main in names:
                    raise Problem(f"{main} is the main of {self.name}: only the person lets go of it, in the canvas", 403)
                after = now | names
                held = {n: sorted(k for k in uses if k not in after and n in uses[k]) for n in sorted(names)}
                held = {n: by for n, by in held.items() if by}
                if held:
                    raise Problem("; ".join(f"{n} is used by {', '.join(by)}" for n, by in held.items())
                                  + ": let go of those with it, or keep it", 409)
            else:
                back, todo = set(), list(names)
                while todo:
                    n = todo.pop()
                    if n not in back:
                        back.add(n)
                        todo.extend(u for u in uses.get(n, ()) if u in now)
                after = now - back
            settings = self.settings
            if after:
                settings["let_go"] = sorted(after)
            else:
                settings.pop("let_go", None)
            (self.dir / "monet.json").write_text(json.dumps(settings, indent=1) + "\n")
            self.touch()
            return {"let_go": sorted(after)}

    @staticmethod
    def _with(uses: dict, now: set, names: set, main: str | None = None) -> set:
        """These and what they use, all the way down, that no Note kept still uses (canvas/tree.js letGoWith, the same).
        The main is never taken along (a design that imports it does not make it its own), nor what it uses: only when
        it is named itself."""
        kept = {n: u for n, u in uses.items() if n not in now}
        take, todo = set(), [n for n in names if n in kept]
        while todo:
            n = todo.pop()
            if n not in take:
                take.add(n)
                todo.extend(u for u in kept[n] if u in kept and (u != main or u in names))
        again = True
        while again:
            again = False
            for n in sorted(take - names):
                if any(n in u for k, u in kept.items() if k not in take):
                    take.discard(n)
                    again = True
        return take | names

    def let_go_with(self, names) -> list[str]:
        uses = self._uses()
        return sorted(self._with(uses, self._let_go(uses), {str(n) for n in names or []}, (self.status()["main"] or {}).get("note")))

    def _versioned(self, gone: set) -> list[Path]:
        """The files a version keeps of the draft: every Note and module with its checks, but none let go, and the settings."""
        return ([f for f in self.dir.glob("*.py") if f.stem not in gone] + [f for f in self.dir.glob("*.checks.json") if f.name[:-12] not in gone]
                + [self.dir / "monet.json"])

    def set_repository(self, repository) -> str | None:
        """The project's GitHub repository, owner/name (or None): where notes left on a shared study are opened as
        issues, by the one who leaves them. A setting, kept in monet.json; nothing here talks to GitHub."""
        repo = str(repository or "").strip().removeprefix("https://github.com/").removesuffix(".git").strip("/")
        if repo and not re.match(r"^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})/[A-Za-z0-9._-]{1,100}$", repo):
            raise Problem("a GitHub repository is owner/name, as in github.com/owner/name")
        with self.lock:
            settings = self.settings
            if repo:
                settings["repository"] = repo
            else:
                settings.pop("repository", None)
            (self.dir / "monet.json").write_text(json.dumps(settings, indent=1) + "\n")
            self.touch()
        return repo or None

    def study_by_id(self, sid: str) -> tuple[str, dict] | None:
        """(name, study) of the study with this id: what a share link holds, so a rename does not lose it."""
        return next(((n, st) for n, st in self.studies().items() if st.get("id") == sid), None)

    def study_id(self, name: str) -> str:
        """A study's id, given to it now if it has none yet (one kept before there were ids)."""
        study = self.studies().get(name)
        if study is None:
            raise Problem(f"no study {name!r} in {self.name}", 404)
        if not study.get("id"):
            study = self.set_study(name, study)[name]
        return study["id"]

    def studies(self) -> dict:
        """The project's motion studies, by name: monet.json's `studies`, and the timeline an assembly had before
        there were studies (`animations`), as a study named after it, of it."""
        settings = self.settings
        out = dict(settings.get("studies") or {})
        for note, anim in (settings.get("animations") or {}).items():
            out.setdefault(note, {**anim, "of": note})
        return out

    def animations(self) -> dict:
        """Each assembly's own study (the one named after it), as the timelines were kept before studies."""
        return {n: {k: v for k, v in s.items() if k not in ("of", "id")} for n, s in self.studies().items() if s.get("of", n) == n}

    def set_study(self, name: str, study: dict | None) -> dict:
        """A motion study, named (clean_study), or (None) taken away. Kept in monet.json beside the looks: nothing is
        built from it, an archive carries it, and the canvas plays it. Answers every study."""
        if not STUDY_NAME.match(str(name)):
            raise Problem("a study's name is letters, digits, spaces, _ . -, beginning with a letter or digit, at most 48")
        clean = None if study is None else clean_study(study)
        with self.lock:
            settings = self.settings
            studies = settings.setdefault("studies", {})
            for note, anim in (settings.pop("animations", None) or {}).items():      # the timelines of before: studies now
                studies.setdefault(note, {**anim, "of": note})
            if clean is None:
                studies.pop(name, None)
            else:
                # its id: the one it was given (a rename is the study written under its new name, with its id), else the
                # one it had under this name, else a new one
                clean["id"] = clean.get("id") or (studies.get(name) or {}).get("id") or secrets.token_hex(8)
                studies[name] = clean
            (self.dir / "monet.json").write_text(json.dumps(settings, indent=1) + "\n")
            self.touch()
        return self.studies()

    def set_animation(self, note: str, animation: dict | None) -> dict:
        """An assembly's own timeline (its study named after it), as it was set before there were studies: what the
        study has besides its timeline (camera, section, parts shown and see-through, view) stays as it is. Answers
        every assembly's own study, as `animations` were."""
        if not re.match(rf"^{_NOTE}$", str(note)):
            raise Problem(f"{note!r} is not the name of a Note")
        if animation is None:
            self.set_study(note, None)
        else:
            if not isinstance(animation, dict):
                raise Problem("an animation is {fps, length, tracks}")
            had = self.studies().get(note) or {}
            keep = {k: v for k, v in had.items() if k in ("camera", "section", "visible", "clear", "view")}
            self.set_study(note, {**keep, **animation, "of": note})
        return self.animations()

    @property
    def tolerance(self) -> float:
        return float((self.printer or {}).get("tolerance", 0.1))

    def touch(self) -> None:
        """Tell the open canvases that something changed."""
        self.out.mkdir(exist_ok=True)
        (self.out / ".rev").write_text(str(time.time_ns()))

    @property
    def rev(self) -> str:
        f = self.out / ".rev"
        return f.read_text() if f.exists() else "0"

    # ---- files -------------------------------------------------------------------
    def files(self) -> list[str]:
        return sorted(p.stem for p in self.dir.glob("*.py") if notes.NAME_RE.match(p.stem))

    def _path(self, name: str) -> Path:
        if not notes.NAME_RE.match(name or ""):
            raise Problem("a Note's name is a Python module name: lowercase letters, digits, underscores")
        return self.dir / f"{name}.py"

    def read(self, name: str) -> str:
        p = self._path(name)
        if not p.exists():
            raise Problem(f"no Note {name!r} in {self.name}; there are: {', '.join(self.files()) or 'none yet'}", 404)
        return p.read_text()

    def is_note(self, name: str) -> bool:
        return notes.parse(self.read(name))["is_note"]

    # ---- what a folder keeps beside the Notes ---------------------------------------
    def kept(self) -> dict:
        """The files a project keeps beside its Notes and its brief, as an archive carries them: each Note's checks
        (<note>.checks.json) and the settings (monet.json: printer, material, looks, animations). With these in the
        folder, the folder is the whole project: a git repository of it can be worked on anywhere."""
        files = sorted(self.dir.glob("*.checks.json")) + [self.dir / "monet.json"]
        return {f.name: f.read_text(encoding="utf-8") for f in files if f.is_file() and not f.is_symlink() and ARCHIVED.match(f.name)}

    def keep(self, files: dict, by: str = "agent") -> dict:
        """What a folder keeps (as kept() gives it), brought in: **only what the agent's door may do anyway.** A check
        the project does not have is added. A check it has is never changed and never removed, whatever the folder
        says: that is the person's, in the canvas, and is answered under `left`. Printer, material, looks, animations and
        studies are set as the folder has them (an agent may set those); none is taken away."""
        if not isinstance(files, dict) or len(files) > MAX_ARCHIVE_FILES or sum(len(str(v)) for v in files.values()) > 2_000_000:
            raise Problem("files is {name: text}: the checks and the settings of one project")
        added, did, left = {}, [], {}
        same = lambda a, b: all(a.get(k) == b.get(k) for k in ("what", "min", "max", "equals", "bed"))
        for name, text in sorted(files.items()):
            say = left.setdefault(name, [])
            try:
                doc = json.loads(text)
            except (TypeError, ValueError):
                say.append("cannot be read as JSON")
                continue
            if name == "monet.json" and isinstance(doc, dict):
                now = self.settings
                try:
                    if (doc.get("printer"), doc.get("material")) != (now.get("printer"), now.get("material")) and (doc.get("printer") or doc.get("material")):
                        self.set_profile(doc.get("printer") or None, doc.get("material") or None)
                        did.append("printer and material")
                    for note, anim in (doc.get("animations") or {}).items() if isinstance(doc.get("animations"), dict) else ():
                        if anim != self.animations().get(note):
                            self.set_animation(note, anim)
                            did.append(f"the animation of {note}")
                    for name, study in (doc.get("studies") or {}).items() if isinstance(doc.get("studies"), dict) else ():
                        if study != self.studies().get(name):
                            self.set_study(name, study)
                            did.append(f"the study {name}")
                    for part, look in (doc.get("looks") or {}).items() if isinstance(doc.get("looks"), dict) else ():
                        if isinstance(look, dict) and look != (now.get("looks") or {}).get(part):
                            self.set_look([part], look.get("material"), look.get("color"))
                            did.append(f"the look of {part}")
                    if doc.get("repository") and doc.get("repository") != now.get("repository"):
                        self.set_repository(doc.get("repository"))
                        did.append("the repository")
                except Problem as e:
                    say.append(str(e))
                if sorted(doc.get("let_go") or []) != sorted(now.get("let_go") or []):
                    say.append("let_go: designs are let go of with the tool let_go (or by the person in the canvas), never from a folder: left as it is here")
                say += [f"{k}: not a setting Monet keeps" for k in doc if k not in ("printer", "material", "looks", "animations", "studies", "repository", "let_go")]
            elif (m := re.fullmatch(rf"({_NOTE})\.checks\.json", name)) and isinstance(doc, dict) and isinstance(doc.get("checks"), list):
                note = m.group(1)
                if note not in self.files():
                    say.append(f"there is no Note {note} here")
                    continue
                with self.lock:
                    have = {c["id"]: c for c in self.checks(note)}
                    for c in doc["checks"]:
                        try:
                            new = feynman.clean(c if isinstance(c, dict) else {}, by)
                        except (TypeError, ValueError) as e:
                            say.append(f"a check that cannot be kept: {e}")
                            continue
                        if new["id"] not in have:
                            self.add_check(note, c, by)
                            added.setdefault(note, []).append(new["id"])
                        elif not same(new, have[new["id"]]):
                            say.append(f"{new['id']}: another check here by that name; only the person changes a check, in the canvas")
                    gone = sorted(set(have) - {str(c.get("id")) for c in doc["checks"] if isinstance(c, dict)})
                    say += [f"{i}: here and not in the folder; only the person removes a check, in the canvas" for i in gone]
            else:
                say.append("not a file a project keeps (<note>.checks.json, monet.json)")
        return {"project": self.name, "added": added, "set": did, "left": {k: v for k, v in left.items() if v}}

    # ---- the brief (PROJECT.md) ----------------------------------------------------
    def brief(self, where: str = "") -> dict:
        """The project in words, for whoever picks it up next. Before one is written: empty, with a start to fill in."""
        f = self.dir / BRIEF
        text = f.read_text(encoding="utf-8") if f.is_file() else ""
        out = {"project": self.name, "file": BRIEF, "text": text, "bytes": len(text.encode("utf-8")),
               "updated": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(f.stat().st_mtime)) if text else None}
        if not text:
            out["template"] = BRIEF_TEMPLATE.format(project=self.name, where=where or f"project `{self.name}`")
        return out

    def brief_row(self) -> dict | None:
        f = self.dir / BRIEF
        return {"bytes": f.stat().st_size, "updated": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(f.stat().st_mtime))} if f.is_file() else None

    def write_brief(self, text) -> dict:
        """The whole of it, as text. It is no Note and no check: nothing is built from it, nothing is tested by it."""
        if not isinstance(text, str):
            raise Problem("the brief is text (Markdown)")
        text = text.replace("\r\n", "\n").replace("\x00", "")
        if len(text.encode("utf-8")) > MAX_BRIEF:
            raise Problem(f"the brief is at most {MAX_BRIEF // 1000} kB: it is what the next one reads first, keep to what they need", 413)
        with self.lock:
            f = self.dir / BRIEF
            if text.strip():
                f.write_text(text if text.endswith("\n") else text + "\n", encoding="utf-8")
            else:
                f.unlink(missing_ok=True)
            self.touch()
        return self.brief()

    # ---- the docs (PROJECT.md and the other Markdown beside the Notes) -------------------
    def doc_paths(self) -> list[str]:
        return doc_paths(self.dir)

    # ---- the materials: Monet's own and the project's (materials/<name>/, kept as the docs are) ----------------
    def own_materials(self) -> dict:
        """{name: {file: text}} of the project's own materials (materials/<name>/shader.glsl)."""
        out = {}
        for path in self.doc_paths():
            m = MATERIAL_RE.match(path)
            if m:
                out.setdefault(m.group(1), {})[m.group(2)] = (self.dir / path).read_text(encoding="utf-8")
        return out

    def materials(self) -> dict:
        """Every material a part of this project can be, with its files: {name: {"name", "own", "files", "profile"}}.
        Monet's own (read only, with a profile: density and the rest) first, then the project's (no physics yet)."""
        out = {k: {**v, "own": False} for k, v in self.ws.all.monet_materials().items()}
        for name, files in self.own_materials().items():
            if name not in out:
                out[name] = {"name": name, "own": True, "files": files, "profile": None}
        return out

    def material_names(self) -> set:
        return set(self.ws.all.profile_names("materials")) | set(self.own_materials())

    def chosen(self, note: str, single: bool):
        """part name -> the material chosen for it in the canvas (looks), or None: by the part's name, else by the
        Note an instance of it comes from (glass_stack_1/glass_3 is a glass), else, for a Note of one part, the Note's."""
        looks, there = self.settings.get("looks") or {}, self.material_names()
        def pick(part: str):
            for key in (part, re.sub(r"_\d+$", "", part.split("/")[-1]), note if single else None):
                m = (looks.get(key) or {}).get("material") if key else None
                if isinstance(m, str) and m in there:      # a material taken away since: what the Note says again
                    return m
            return None
        return pick

    def boms(self) -> list[str]:
        """The Notes with a BOM (a plain literal, read, never run): the Docs room lists a bill of materials for each."""
        return [n for n in self.files() if notes.parse(self.read(n)).get("bom")]

    def docs(self) -> list[dict]:
        """The project's Markdown: its brief first, then its docs and its own skills, by path."""
        out = []
        for d in self.doc_paths():
            st = (self.dir / d).stat()
            out.append({"path": d, "bytes": st.st_size, "updated": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(st.st_mtime))})
        return out

    def _doc(self, path: str) -> Path:
        if not is_doc(path):
            raise Problem(f"{path!r} is not the name of a doc: a .md file, at most four folders deep, of letters, digits, _ . -")
        f = (self.dir / path)
        if not f.resolve().is_relative_to(self.dir.resolve()) or f.is_symlink():
            raise Problem(f"{path!r} is not a doc of this project", 404)
        return f

    def doc(self, path: str) -> dict:
        f = self._doc(path)
        if not f.is_file():
            raise Problem(f"no doc {path!r} in {self.name}", 404)
        text = f.read_text(encoding="utf-8")
        return {"project": self.name, "path": path, "text": text, "sha": sha(text), "bytes": len(text.encode("utf-8")),
                "updated": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(f.stat().st_mtime))}

    def write_doc(self, path: str, text, was: str | None = None) -> dict:
        """A doc, the whole of it (empty: taken away). `was`: the sha of the text it was written over; when the doc
        has changed since (the agent, another window), nothing is written and the answer is 409 with what it is now."""
        f = self._doc(path)
        m = MATERIAL_RE.match(path)
        if m and m.group(1) in self.ws.all.profile_names("materials"):
            raise Problem(f"{m.group(1)} is one of Monet's own materials (read only): give yours another name", 409)
        if not isinstance(text, str):
            raise Problem("a doc is text (Markdown, or a material's GLSL)")
        text = text.replace("\r\n", "\n").replace("\x00", "")
        if len(text.encode("utf-8")) > MAX_BRIEF:
            raise Problem(f"a doc is at most {MAX_BRIEF // 1000} kB", 413)
        with self.lock:
            now = f.read_text(encoding="utf-8") if f.is_file() else ""
            if was is not None and sha(now) != was:
                raise Problem(f"{path} was changed meanwhile (by the agent, or in another window)", 409, current={"text": now, "sha": sha(now)})
            if text.strip():
                text = text if text.endswith("\n") else text + "\n"
                if not f.is_file():
                    have = self.docs()
                    if len(have) >= MAX_DOCS:
                        raise Problem(f"a project has at most {MAX_DOCS} docs", 413)
                if sum(d["bytes"] for d in self.docs() if d["path"] != path) + len(text.encode("utf-8")) > MAX_DOCS_BYTES:
                    raise Problem(f"a project's docs are at most {MAX_DOCS_BYTES // 1_000_000} MB together", 413)
                f.parent.mkdir(parents=True, exist_ok=True)
                f.write_text(text, encoding="utf-8")
            else:
                f.unlink(missing_ok=True)
                for up in f.relative_to(self.dir).parents:      # an emptied folder goes with its last doc
                    if str(up) != "." and (self.dir / up).is_dir() and not any((self.dir / up).iterdir()):
                        (self.dir / up).rmdir()
            self.touch()
        return {"project": self.name, "path": path, "sha": sha(text if text.strip() else ""), "bytes": len(text.encode("utf-8")) if text.strip() else 0}

    def archive(self) -> bytes:
        """The project as a zip, in a folder of its name: to keep, or to upload here or to another Monet. The Notes,
        their checks, the settings and the saved versions; not the builds, which are made again from the Notes."""
        buf = io.BytesIO()
        with self.lock, zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
            docs = [self.dir / d for d in self.doc_paths()] + [v / d for v in sorted(self.vdir.glob("[0-9][0-9][0-9][0-9]")) for d in doc_paths(v)]
            for f in dict.fromkeys(sorted(self.dir.glob("*")) + sorted(self.vdir.glob("[0-9][0-9][0-9][0-9]/*")) + docs):
                rel = f.relative_to(self.dir).as_posix()
                if archived(rel) and f.is_file() and not f.is_symlink():
                    z.write(f, f"{self.name}/{rel}")
        return buf.getvalue()

    def note_names(self) -> list[str]:
        return [n for n in self.files() if self.is_note(n)]

    # ---- builds (made by the agent; nothing is built here) ---------------------------
    def _building(self, name: str) -> threading.RLock:
        with _locks_guard:
            return _locks.setdefault(f"{self.dir}/{name}", threading.RLock())

    def _fresh(self, result: dict | None, where: Path | None = None) -> bool:
        """Whether a build is of the files as they are now (in the project, or in a saved version: where): with this
        server's Monet and kernel, and every file it read unchanged (the Note's own TAGS, JOINTS, GROUND and TIPS
        aside: note.geometry_key)."""
        where = where or self.dir
        if not result or not result.get("deps") or result.get("libs") != runner.versions():
            return False
        return all(DEP.match(f) and (where / f).exists() and notes.dep_key(f, (where / f).read_bytes(), result.get("note")) == h
                   for f, h in result["deps"].items())

    def _stale(self, where: Path, result: dict) -> str | None:
        """The first file a build read that is not as it was then, or what else makes it not current."""
        if result.get("libs") != runner.versions():
            return f"built with {result.get('libs')}, and this server has {runner.versions()}"
        for f, h in (result.get("deps") or {}).items():
            if not DEP.match(f) or not (where / f).exists():
                return f"{f} is not in the project"
            if notes.dep_key(f, (where / f).read_bytes(), result.get("note")) != h:
                return f"{f} is not as it was when that build was made"
        return None

    def cached(self, name: str) -> dict | None:
        if not notes.NAME_RE.match(name or ""):
            return None
        f = self.out / name / "result.json"
        try:
            return json.loads(f.read_text()) if f.exists() else None
        except json.JSONDecodeError:
            return None

    def waiting(self, name: str) -> str:
        """What the agent is told when a Note has no build for its source as it is now."""
        what = "has no build for its source as it is now" if self.cached(name) else "is not built yet"
        return f"{name} {what}: your agent builds it on its own computer and uploads it (monet.py build {self.name} {name})"

    def result(self, name: str, exports=()) -> dict:
        """The current build of a Note: what the agent built for its files as they are now. None is made here: one
        that is not current is refused (409). Where only the Note's TAGS, JOINTS, GROUND or TIPS changed since (the
        person tagged a face, made a joint), its tags and joints are worked out again from what the build left."""
        source = self.read(name)
        with self._building(name):
            r = self.cached(name)
            if not self._fresh(r):
                raise Problem(self.waiting(name), 409)
            if r["ok"] and r.get("literals") != notes.literals_key(source):
                r = self._derive(name, r, source)
            missing = [e for e in exports if not (self.out / name / f"model.{e}").exists()]
            if r["ok"] and missing:
                raise Problem(f"{name} was built without {', '.join(missing)}: your agent builds it again with "
                              f"--export {','.join(missing)} (monet.py build {self.name} {name} --export {','.join(missing)})", 409)
            return r

    def _derive(self, name: str, r: dict, source: str) -> dict:
        """The build's tags and joints worked out again for the Note's TAGS, JOINTS, GROUND and TIPS as they are now,
        from what the build left (monet/derive.py): nothing of the Note is run for it."""
        from . import render
        out = self.out / name
        parsed = notes.parse(source)
        verts, tris, _ = render.load(out / "model.glb")
        geo = json.loads((out / "faces.json").read_text())
        r = dict(r)
        key = f"{self.dir}/{name}"
        _checking[key] = {"done": 0.0, "since": time.time()}
        try:
            r["tags"], r["motion"] = derive.found({k: parsed[k] for k in ("tags", "joints", "ground", "tips", "placed", "poses", "keepout")},
                                                  r["fingerprint"]["bbox"], geo, verts, tris, r.get("snaps") or {},
                                                  before=r.get("motion"),      # the same build: its sweeps kept where they hold
                                                  progress=lambda f: _checking.__setitem__(key, {**_checking.get(key, {}), "done": round(f, 3)}))
        finally:
            _checking.pop(key, None)
        r["literals"] = notes.literals_key(source)
        tmp = out / "result.json.new"
        tmp.write_text(json.dumps(r, default=str))
        tmp.replace(out / "result.json")
        return r

    def checking(self, name: str) -> dict:
        """How far the joints of `name` are being worked out again ({"done": 0…1, "seconds"}), or {} when they are not."""
        self._path(name)
        c = _checking.get(f"{self.dir}/{name}")
        return {"done": c["done"], "seconds": round(time.time() - c["since"], 1)} if c else {}

    def accept_build(self, name: str, files: dict, version: int | None = None) -> dict:
        """What the agent built of a Note, uploaded: {file name: bytes}. Taken only if it is a build of the files as
        they are here (in the project, or in saved version `version`), with this server's Monet and kernel; each file
        by its name, and nothing else. Answers the report (or, of a saved version, its load check)."""
        self._path(name)
        r = _build_problem(name, files)
        with self.lock, self._building(name):
            if version is None:
                where = self.dir
            else:
                where = self._vpath(int(version))
                if not (where / "meta.json").exists():
                    raise Problem(f"there is no version {version} of {self.name}", 404)
            if not (where / f"{name}.py").exists():
                raise Problem(f"there is no Note {name!r} in {self.name}" + (f" version {version}" if version is not None else ""), 404)
            why = self._stale(where, r)
            if why:
                raise Problem(f"that build of {name} is not of the files here: {why}. Build it again from them "
                              f"(monet.py build fetches them)", 409)
            r["built"] = "agent"
            files = {**files, "result.json": json.dumps(r, default=str).encode()}
            outs = where / "out"
            outs.mkdir(exist_ok=True)
            coming, gone = outs / f".incoming-{name}-{time.time_ns()}", outs / f".gone-{name}-{time.time_ns()}"
            try:
                coming.mkdir()
                for f, data in files.items():
                    (coming / f).write_bytes(data)
                if (outs / name).exists():
                    (outs / name).rename(gone)
                coming.rename(outs / name)      # the new build whole, or the old one as it was
            finally:
                shutil.rmtree(coming, ignore_errors=True)
                shutil.rmtree(gone, ignore_errors=True)
            if version is not None:
                return {"version": int(version), "accepted": True, "load_check": self.load_check(name)}
            if r["ok"]:
                self._took(name, {"seconds": r.get("wall") or r.get("seconds"), "at": now(), "by": "agent", "build": r.get("build_seconds")})
            self.touch()
        return self.report(name)

    def took(self) -> dict:
        """How long the last good build of each Note took on the agent's computer: {seconds, at, by, build (in the
        Note's own build())}."""
        try:
            return json.loads((self.out / ".times.json").read_text())
        except (OSError, json.JSONDecodeError):
            return {}

    def _took(self, name: str, entry: dict) -> None:
        with _times_guard:
            self.out.mkdir(exist_ok=True)
            times = {**self.took(), name: entry}
            tmp = self.out / ".times.json.new"
            tmp.write_text(json.dumps(times, indent=1))
            tmp.replace(self.out / ".times.json")

    # ---- facts worked out when reporting: what it is made of and weighs, what gravity asks of its joints, its BOM ----
    def note_material(self, name: str) -> str | None:
        """The MATERIAL a Note says it is made of, if it says (read, not run)."""
        try:
            m = notes.parse(self.read(name)).get("material")
        except Problem:
            return None
        return m if isinstance(m, str) else None

    def _printed(self, name: str) -> dict | None:
        """What a printed Note of this project is as it prints: its size, its pieces' sizes, its material."""
        if not isinstance(name, str) or not notes.NAME_RE.match(name):      # a name from a Note: never a path
            return None
        r = self.cached(name)
        if not r or not r.get("ok") or not self._fresh(r):
            return None
        bb = r["fingerprint"]["bbox"]
        size = [bb[3] - bb[0], bb[4] - bb[1], bb[5] - bb[2]]
        pieces = [[q["bbox"][3] - q["bbox"][0], q["bbox"][4] - q["bbox"][1], q["bbox"][5] - q["bbox"][2]] for q in r.get("pieces") or []]
        return {"size": size, "pieces": pieces, "material": self.note_material(name) or self.settings.get("material")}

    def facts(self, name: str, r: dict, source: str | None = None) -> dict:
        """A build with what the server works out from it and the Note's literals, none of which needs a build again:
        `materials` (each part's material and grams), torque in `motion` (what gravity asks of each joint), `bom`.
        Worked out again whenever any of it can have changed."""
        if not r.get("ok"):
            return r
        source = self.read(name) if source is None else source
        parsed = notes.parse(source)
        out = self.out / name
        bom_spec = parsed.get("bom") if isinstance(parsed.get("bom"), dict) else {}
        printed = sorted({e["print"] for e in bom_spec.values() if isinstance(e, dict) and isinstance(e.get("print"), str)
                          and notes.NAME_RE.match(e["print"])})       # names of Notes of this project, never paths
        stamp = json.dumps([str(out), (out / "model.glb").stat().st_mtime_ns if (out / "model.glb").exists() else 0, r.get("literals"),
                            [parsed[k] for k in ("material", "materials", "mass", "bom", "drives")],
                            sha(json.dumps([parsed.get(k) for k in ("circuit", "board", "copper")], sort_keys=True, default=str)), self.settings.get("material"),
                            self.settings.get("printer"), self.settings.get("looks"), sorted(self.own_materials()),
                            {n: [self.note_material(n), (self.cached(n) or {}).get("fingerprint")] for n in printed}],
                           sort_keys=True, default=str)
        if stamp in _facts_cache:
            return {**r, **_facts_cache[stamp], "motion": {**(r.get("motion") or {}), **_facts_cache[stamp].get("motion", {})} if r.get("motion") else None}
        profiles = self.ws.all.profiles_of("materials")
        keep = set(r.get("keepouts") or [])
        parts = [q for q in (r.get("parts") or []) if q["name"] not in keep] or [{"name": name, "volume": r["fingerprint"]["volume"]}]
        if len(parts) == 1 and not r.get("keepouts"):       # one part: the whole of it, by the kernel's own volume
            parts = [{**parts[0], "volume": r["fingerprint"]["volume"]}]
        spec = parsed.get("bom") if isinstance(parsed.get("bom"), dict) else None
        rows = materials.of_parts(parsed, parts, self.settings.get("material"), profiles, self.note_material,
                                  (lambda part: materials.first(spec, part)[1]) if spec else None, self.chosen(name, len(parts) == 1))
        got = {"materials": {"parts": rows, **materials.summary(rows), "default": self.settings.get("material"),
                             "problems": materials.problems_of(parsed, self.material_names()) + boms.problems_of(parsed.get("bom"))}}
        if len(rows) == 1:
            only = next(iter(rows.values()))
            got["materials"]["material"] = only["material"]
            got["materials"]["profile"] = profiles.get(only["material"]) if only["material"] else None
        motion = r.get("motion")
        if motion or spec:
            verts, tris, geo = _mesh(out)
        if motion and motion.get("joints"):
            centres = materials.centres(verts, tris, geo["parts"])
            torque = joints.torque(motion, {p: rows[p]["mass_g"] for p in rows}, centres)
            drives = parsed.get("drives") if isinstance(parsed.get("drives"), dict) else {}
            for j, d in drives.items():
                if j in torque and isinstance(d, dict) and isinstance(d.get("torque_nmm" if torque[j]["unit"] == "N·mm" else "force_n"), (int, float)):
                    have = float(d.get("torque_nmm" if torque[j]["unit"] == "N·mm" else "force_n"))
                    torque[j]["drive"] = d
                    torque[j]["margin"] = round(min(1e6, have / max(torque[j]["max"], 1e-6)), 3)
            got["motion"] = {"torque": torque}
        if spec:
            by_name = {q["name"]: q for q in geo["parts"]}
            got["bom"] = boms.roll_up(spec, r.get("parts") or [], rows, keep,
                                      lambda q: boms.length_along(verts, tris, geo["faces"], by_name.get(q["name"], q)),
                                      self._printed, (self.printer or {}).get("bed"))
        if any(parsed.get(k) for k in ("circuit", "board", "copper")):      # a circuit, a board: what a check can hold of them
            got["electronics"] = self._electronics_facts(parsed)
        if len(_facts_cache) > 32:
            _facts_cache.clear()
        _facts_cache[stamp] = got
        return {**r, **got, "motion": {**motion, **got.get("motion", {})} if motion else motion}

    def bom(self, name: str) -> dict:
        """The bill of materials of an assembly: what to print and how many, the cut list, what to buy."""
        r = self.facts(name, self.result(name))
        if not r["ok"]:
            raise Problem(f"{name} does not build: {r.get('error')}", 409)
        if "bom" not in r:
            raise Problem(f"{name} has no BOM: give the Note BOM = {{part or pattern: {{print: Note}} | {{stock: name}} | {{buy: name}}}}")
        return {"note": name, **r["bom"], "mass_g": r["materials"]["mass_g"]}

    def report(self, name: str, result: dict | None = None) -> dict:
        """Build and checks of one Note: what the agent and the canvas both look at. A Note with no build for its
        source as it is now says so (state "stale": there is an older one; "unbuilt") and what the agent does."""
        if result is None:
            try:
                result = self.result(name)
            except Problem as e:
                if e.status != 409:
                    raise
                return {"note": name, "built": False, "state": "stale" if self.cached(name) else "unbuilt",
                        "green": False, "waiting": str(e), "checks": []}
        r = self.facts(name, result)
        out = {"note": name, "built": r["ok"], "state": "built" if r["ok"] else "error", "by": r.get("built"), "seconds": r.get("seconds")}
        if r["ok"] and self.took().get(name):
            out["took"] = self.took()[name]
            out["seconds"] = out["took"]["seconds"]
        if not r["ok"]:
            out.update(green=False, error=r.get("error"), checks=[])
            return out
        fp = r["fingerprint"]
        m = feynman.measurements(r)
        out["measure"] = {k: round(m[k], 3) for k in ("volume_cm3", "area_cm2", "size_x", "size_y", "size_z", "min_z", "max_z")}
        out["measure"].update(solids=fp["solids"], faces=fp["faces"], valid=r.get("valid", True), mass_g=m.get("mass_g"))
        mats = r.get("materials") or {}
        if "material" in mats:
            out["material"] = {"name": mats["material"], **({k: mats["profile"].get(k) for k in ("density", "max_temp_c", "printed", "max_solid_thickness")}
                                                             if mats.get("profile") else {}), "how": next(iter(mats["parts"].values()))["how"]}
        if len(r.get("parts") or []) > 1:     # an assembly: what it is made of
            rows = mats.get("parts") or {}
            out["parts"] = [{"name": q["name"], "volume_cm3": round(q["volume"] / 1000, 3),
                             "size": [round(q["bbox"][i + 3] - q["bbox"][i], 2) for i in range(3)],
                             "at": [round((q["bbox"][i + 3] + q["bbox"][i]) / 2, 2) for i in range(3)],
                             **({"material": rows[q["name"]]["material"], "mass_g": rows[q["name"]]["mass_g"]} if q["name"] in rows else {"keepout": True})}
                            for q in r["parts"]]
            out["mass"] = {k: mats.get(k) for k in ("mass_g", "unknown", "by_material")}
        if r.get("pieces"):
            out["pieces"] = [{"name": q["name"], "size": [round(q["bbox"][i + 3] - q["bbox"][i], 2) for i in range(3)],
                              "volume_cm3": round(q["volume"] / 1000, 3), "solids": q["solids"]} for q in r["pieces"]]
        if r.get("bom"):
            out["bom"] = {**r["bom"]["counts"], "unlisted_parts": r["bom"]["unlisted"][:20], "more": "bom(project, note) gives the whole list"}
        out["tags"] = {k: {"resolved": t["resolved"], **({"why": t["why"]} if t.get("why") else {}), "measure": t.get("measure", {})}
                       for k, t in r["tags"].items()}
        rows = [{"id": f"tag-{k}", "what": f"tag.{k}.resolved", "ok": bool(t["resolved"]), "value": bool(t["resolved"]), "expect": "= True",
                 "why": t.get("why") or "every tag must still find its feature", "by": "monet"} for k, t in r["tags"].items()]
        if not r.get("valid", True):
            rows.append({"id": "valid", "what": "valid", "ok": False, "value": False, "expect": "= True", "why": "the solid is not valid geometry", "by": "monet"})
        if r.get("snaps"):
            out["snaps"] = r["snaps"]      # where other Notes may be put (SNAPS)
        mo = r.get("motion")
        if mo:
            out["motion"] = mo      # how the parts may move, and what moving them hits: the canvas poses them by it
            rows += [{"id": f"joint-{k}", "what": f"joint.{k}.resolved", "ok": bool(j["resolved"]), "value": bool(j["resolved"]), "expect": "= True",
                      "why": j.get("why") or "every joint must find its parts and its axis", "by": "monet"} for k, j in mo["joints"].items()]
            if mo["problems"]:
                rows.append({"id": "joints", "what": "joints", "ok": False, "value": False, "expect": "= True", "why": "; ".join(mo["problems"]), "by": "monet"})
            rows += [{"id": f"pose-{k}", "what": f"pose.{k}.resolved", "ok": False, "value": False, "expect": "= True",
                      "why": pose.get("why") or "a pose names joints that move, within their ranges", "by": "monet"}
                     for k, pose in (mo.get("poses") or {}).items() if not pose.get("resolved")]
        try:
            told = notes.parse(self.read(name)).get("lights")
        except Problem:
            told = None
        lit, wrong = lamps.clean(told, [q["name"] for q in r.get("parts") or []] if len(r.get("parts") or []) > 1 else [])
        if lit:
            out["lights"] = lit      # the canvas draws them; they ride their parts as the joints move
        for L in lit:      # a pixels light: its pixels and LEDs, as the build found them (a light added since: a build finds them)
            if L["kind"] == "pixels":
                out.setdefault("pixels", {})[L["name"]] = (r.get("pixels") or {}).get(L["name"]) or {
                    "waiting": "build the Note again: a build finds the pixels and the LEDs under them"}
        if wrong:
            rows.append({"id": "lights", "what": "LIGHTS", "ok": False, "value": False, "expect": "= True", "why": "; ".join(wrong), "by": "monet"})
        el = r.get("electronics")
        if el:      # the circuit and the board in short (the Schematic and PCB rooms show the whole): the agent reads it here
            out["electronics"] = {k: {x: v for x, v in el[k].items() if x not in ("netlist", "pieces", "broken", "stack")} for k in ("circuit", "board") if el.get(k)}
            wrong = [w for k in ("circuit", "board") for w in (el.get(k) or {}).get("problems", [])] + ([el["error"]] if el.get("error") else [])
            if wrong:
                rows.append({"id": "electronics", "what": "CIRCUIT, BOARD, COPPER", "ok": False, "value": False, "expect": "= True", "why": "; ".join(wrong[:6]), "by": "monet"})
        if mats.get("problems"):
            rows.append({"id": "facts", "what": "MATERIAL, MATERIALS, MASS, BOM", "ok": False, "value": False, "expect": "= True",
                         "why": "; ".join(mats["problems"]), "by": "monet"})
        out["checks"] = rows + feynman.evaluate(self.checks(name), r, self.printer)
        out["green"] = all(c["ok"] for c in out["checks"])
        return out

    # ---- writing -----------------------------------------------------------------
    def write(self, name: str, source: str, agent: bool = False, report: bool = True) -> dict:
        path = self._path(name)
        if len(source) > MAX_ELECTRONICS:
            raise Problem("that is too long for a Note")
        parsed = notes.parse(source)
        if len(source) > MAX_SOURCE and not any(parsed.get(k) for k in ("circuit", "board", "copper")):
            raise Problem("that is too long for a Note")
        with self.lock:
            if agent and path.exists() and self.is_note(name):
                lc = self.load_check(name)
                if lc["status"] == "red" and not lc.get("acknowledged"):
                    raise Problem(f"load check is RED for {name}: the saved part no longer rebuilds to what was saved "
                                  f"({'; '.join(c['what'] for c in lc['changes'][:4])}). Do not edit it. Ask the user to look at it in "
                                  "the canvas and acknowledge; only they can.", 409)
                if lc["status"] == "waiting":
                    raise Problem(f"load check of {name} is waiting: {lc['message']}. Then edit it.", 409)
            path.write_text(source if source.endswith("\n") else source + "\n")
            self.touch()
            if not report:      # the canvas: it loads the Note again, and asks `checking` meanwhile
                return {"note": name, "saved": True}
            if parsed["error"] and "syntax" in parsed["error"]:
                return {"note": name, "built": False, "green": False, "error": parsed["error"], "checks": []}
            if not parsed["is_note"]:
                return {"note": name, "module": True, "green": True,
                        "message": "saved as a helper module (no build() in it); the Notes that import it need building again (monet.py build)"}
            report = self.report(name)
            if parsed["error"]:
                report["warning"] = parsed["error"]
            return report

    def delete(self, name: str) -> None:
        with self.lock:
            self.read(name)
            self._path(name).unlink()
            (self.dir / f"{name}.checks.json").unlink(missing_ok=True)
            shutil.rmtree(self.out / name, ignore_errors=True)
            self.touch()

    def set_tags(self, name: str, tags: dict) -> dict:
        with self.lock:
            return self.write(name, notes.set_tags(self.read(name), tags))

    def set_joints(self, name: str, joints: dict, ground=None) -> dict:
        with self.lock:
            return self.write(name, notes.set_joints(self.read(name), joints, ground))

    # ---- electronics: a Note's CIRCUIT, BOARD and COPPER (circuit.py, pcb.py); read and written, never run ----------
    def _electronics_facts(self, parsed: dict) -> dict:
        """What is said of a Note's circuit and board, by what they are (worked out once for each state of them)."""
        key = sha(json.dumps([parsed.get(k) for k in ("circuit", "board", "copper")], sort_keys=True, default=str))
        if key in _electronics_cache:
            return _electronics_cache[key]
        out = {}
        try:
            c = circuits.clean(parsed.get("circuit")) if parsed.get("circuit") else None
            b = pcb.clean_board(parsed.get("board")) if parsed.get("board") else None
            cu = pcb.clean_copper(parsed.get("copper"), b) if parsed.get("copper") and b else None
            if c and c.get("parts"):
                out["circuit"] = circuits.facts(c)
            if b:
                out["board"] = pcb.facts(b, cu or {}, circuits.board_nets(c) if c and c.get("parts") else None)
        except (ValueError, TypeError, KeyError, AttributeError) as e:
            out["error"] = str(e) or type(e).__name__
        if len(_electronics_cache) > 16:
            _electronics_cache.clear()
        _electronics_cache[key] = out
        return out

    def electronics(self, name: str) -> dict:
        """A Note's circuit and board as they are written, with what is said of them: for the Schematic and PCB rooms,
        and for the agent. `sha`: what a change is sent back with, so one made meanwhile is not written over."""
        parsed = notes.parse(self.read(name))
        if parsed["error"]:
            raise Problem(f"{name}: {parsed['error']}", 409)
        got = {k: parsed.get(k) for k in ("circuit", "board", "copper")}
        return {"project": self.name, "note": name, **got, "facts": self._electronics_facts(parsed),
                "sha": sha(json.dumps(got, sort_keys=True, default=str)), "is_note": parsed["is_note"]}

    def set_electronics(self, name: str, circuit=None, board=None, copper=None, was: str | None = None, agent: bool = False) -> dict:
        """Write a Note's CIRCUIT, BOARD or COPPER (each the whole of it; None leaves one as it is). The rest of the
        Note stays as written. A changed BOARD is a changed shape: the Note waits for a build."""
        with self.lock:
            now = self.electronics(name)
            if was is not None and was != now["sha"]:
                raise Problem(f"the circuit of {name} was changed meanwhile (by the agent, or in another window)", 409, current=now)
            source = self.read(name)
            try:
                if circuit is not None:
                    source = notes.set_literal(source, "CIRCUIT", circuits.clean(circuit))
                if board is not None:
                    board = pcb.clean_board(board)
                    source = notes.set_literal(source, "BOARD", board)
                if copper is not None:
                    source = notes.set_literal(source, "COPPER", pcb.clean_copper(copper, board if board is not None else now["board"] or {}))
            except ValueError as e:
                raise Problem(str(e))
            self.write(name, source, agent=agent, report=False)
            return self.electronics(name)

    def sync_electronics(self, name: str, was: str | None = None, agent: bool = False) -> dict:
        """The schematic's parts and nets brought onto the board (`pcb.sync`): new parts beside the outline, the
        nets' pads written again. Nothing on the board is moved or taken away."""
        with self.lock:
            now = self.electronics(name)
            if was is not None and was != now["sha"]:
                raise Problem(f"the circuit of {name} was changed meanwhile (by the agent, or in another window)", 409, current=now)
            if not now["circuit"] or not now["board"]:
                raise Problem(f"{name} needs a CIRCUIT and a BOARD for the one to be brought onto the other")
            try:
                circuit, board, copper, said = pcb.sync(circuits.clean(now["circuit"]), pcb.clean_board(now["board"]), now["copper"])
            except ValueError as e:
                raise Problem(str(e))
            return {**self.set_electronics(name, circuit, board, copper, agent=agent), "said": said}

    def new_electronics(self, name: str) -> dict:
        """A Note to draw a circuit in and lay a board out for: made in the canvas, empty."""
        if not notes.NAME_RE.match(name or ""):
            raise Problem("a name of lowercase letters, digits and _, starting with a letter")
        with self.lock:
            if self._path(name).exists():
                raise Problem(f"there is a {name} in {self.name} already", 409)
            self.write(name, ELECTRONICS_TEMPLATE.format(name=name), report=False)
            return self.electronics(name)

    def pose(self, name: str, given: dict | None = None, free: dict | None = None) -> dict:
        """What the parts hit with the joints at these values (and free parts where `free` puts them): from the
        build's own mesh. Nothing of the Note is run for it."""
        r = self.result(name)
        if not r["ok"] or not r.get("motion"):
            raise Problem(f"{name} has no joints to move" if r["ok"] else f"{name} does not build", 404)
        mo = r["motion"]
        unknown = [k for k in (given or {}) if k not in mo["joints"]]
        if unknown:
            raise Problem(f"no joint {', '.join(map(repr, unknown))} in {name}; there are: {', '.join(mo['joints'])}")
        shapes = _shapes(self.out / name)
        return {"values": {k: round(v, 4) for k, v in joints.values(mo, given).items()},
                "clashes": joints.pose_clashes(mo, shapes, given, free), "unchecked": mo.get("unchecked", [])}

    # ---- checks (Feynman) --------------------------------------------------------
    def _checks_file(self, name: str) -> Path:
        self._path(name)
        return self.dir / f"{name}.checks.json"

    def checks(self, name: str) -> list:
        return feynman.load(self._checks_file(name))

    def all_checks(self) -> dict:
        """Every Note's checks as they are kept (not run): what the canvas's Find looks through, so that a check is
        found in a project of hundreds of Notes without opening each. Notes without a check are left out."""
        out = {}
        for name in self.files():
            got = self.checks(name)
            if got:
                out[name] = [{**c, "expect": feynman._expect(c) if c.get("what") != "fits_bed" else "fits the bed"} for c in got]
        return out

    def add_check(self, name: str, check: dict, by: str) -> dict:
        with self.lock:
            self.read(name)
            c = feynman.clean(check, by)
            have = self.checks(name)
            if any(x["id"] == c["id"] for x in have):
                raise Problem(f"there is already a check {c['id']!r} on {name}" + (": checks are the user's, an agent can add one but not change one" if by == "agent" else ""), 409)
            feynman.store(self._checks_file(name), have + [c])
            self.touch()
            return c

    def put_check(self, name: str, check_id: str, check: dict | None) -> None:
        """Change or (None) remove a check. The user's door only."""
        with self.lock:
            have = self.checks(name)
            if not any(x["id"] == check_id for x in have):
                raise Problem(f"no check {check_id!r} on {name}", 404)
            new = [] if check is None else [feynman.clean({**check, "id": check_id}, "user")]
            feynman.store(self._checks_file(name), [y for x in have for y in (new if x["id"] == check_id else [x])])
            self.touch()

    # ---- versions ----------------------------------------------------------------
    def versions(self, name: str | None = None) -> list[dict]:
        out = []
        for d in sorted(self.vdir.glob("[0-9][0-9][0-9][0-9]")) if self.vdir.is_dir() else []:
            if not (d / "meta.json").exists():
                continue
            meta = json.loads((d / "meta.json").read_text())
            if name is None or meta["notes"].get(name, {}).get("v") == meta["n"]:
                out.append(meta)
        return out

    def head(self) -> dict | None:
        v = self.versions()
        return v[-1] if v else None

    def _vpath(self, n: int) -> Path:
        return self.vdir / f"{int(n):04d}"

    def saved(self, name: str, version: int | None = None) -> dict | None:
        """{"fingerprint", "tags", "libs", "v"} of a Note as saved (latest when no version is given)."""
        meta = self.head() if version is None else next((m for m in self.versions() if m["n"] == int(version)), None)
        if not meta or name not in meta["notes"]:
            return None
        v = meta["notes"][name]["v"]
        return {**json.loads((self._vpath(v) / f"{name}.fingerprint.json").read_text()), "v": v}

    def save(self, message: str = "", commit: str = "") -> dict:
        """Nothing is saved on red: every Note must be built for its source as it is and pass its checks. Then the
        whole project is one version."""
        with self.lock:
            gone = set(self.let_go())      # designs the person let go of: not waited for, not in this version
            names = [n for n in self.note_names() if n not in gone]
            if not names:
                raise Problem("there is no Note to save yet" + (" that is not let go" if gone else ""))
            reports = {n: self.report(n) for n in names}
            waiting = {n: r["waiting"] for n, r in reports.items() if r.get("waiting")}
            if waiting:
                return {"saved": False, "waiting": waiting,
                        "message": "nothing is saved before every Note is built for its source as it is: monet.py build "
                                   f"{self.name} builds them all, then save again"}
            red = {n: r for n, r in reports.items() if not r["green"]}
            if red:
                why = {n: r.get("error") or [f"{c['id']}: {c['what']} is {c['value']}, must be {c['expect']}" for c in r["checks"] if not c["ok"]]
                       for n, r in red.items()}
                return {"saved": False, "red": why, "message": "nothing is saved on red: fix the geometry (never the checks), then save again"}
            head = self.head()
            if head and not self.status_changed(head, gone):
                return {"saved": True, "version": head["n"], "changed": [], "unchanged": True,
                        "message": "nothing has changed since this version: no new one was made"}
            n = (head["n"] + 1) if head else 1
            # written beside the versions and moved into place whole: a version is there entirely or not at all
            vdir = self.vdir / f".saving-{n:04d}"
            shutil.rmtree(vdir, ignore_errors=True)
            vdir.mkdir(parents=True)
            for f in self._versioned(gone) + [self.dir / BRIEF]:
                if f.exists():
                    shutil.copy2(f, vdir / f.name)
            for d in self.doc_paths():      # the docs as they were, in their folders
                (vdir / d).parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(self.dir / d, vdir / d)
            meta = {"n": n, "at": now(), "message": str(message).strip()[:300], "commit": str(commit).strip()[:64], "notes": {}}
            changed = []
            for name in names:
                # what was built of it, kept with the version: its load check, and exports of the version
                (vdir / "out" / name).mkdir(parents=True)
                for f in ("result.json", "model.stl", "model.3mf", "model.step"):
                    if (self.out / name / f).exists():
                        shutil.copy2(self.out / name / f, vdir / "out" / name / f)
                r = self.cached(name)
                fp = {"fingerprint": r["fingerprint"], "tags": {k: {"resolved": t["resolved"], "measure": t.get("measure", {})} for k, t in r["tags"].items()},
                      "libs": r["libs"], "params": r.get("params", {})}
                before = self.saved(name)
                if before and before["fingerprint"] == fp["fingerprint"] and before["tags"] == fp["tags"]:
                    meta["notes"][name] = {"v": before["v"]}
                    continue
                shutil.copy2(self.out / name / "model.glb", vdir / f"{name}.glb")
                (vdir / f"{name}.fingerprint.json").write_text(json.dumps(fp, indent=1))
                meta["notes"][name] = {"v": n}
                changed.append(name)
            (vdir / "meta.json").write_text(json.dumps(meta, indent=1))
            vdir.rename(self._vpath(n))
            # what was just built is what was just saved: the load check of this version starts green
            self._load_cache_write({name: {"status": "green", "tolerance": self.tolerance, "changes": []} for name in names}, n)
            self.touch()
            return {"saved": True, "version": n, "changed": changed, "message": meta["message"]}

    def status_changed(self, head: dict, gone: set | None = None) -> bool:
        """Whether any file a version keeps differs from that version (so a save asked for twice is one save)."""
        src = self._vpath(head["n"])
        now = {f.name: f.read_bytes() for f in self._versioned(set(self.let_go()) if gone is None else gone) if f.exists()}
        then = {f.name: f.read_bytes() for f in list(src.glob("*.py")) + list(src.glob("*.checks.json")) + [src / "monet.json"] if f.exists()}
        return now != then

    def model(self, name: str, version: str | int = "draft", last: bool = False) -> Path:
        """The GLB of the draft or of a saved version. last: the draft's last build even when it is not of the source
        as it is now (the canvas shows it, marked so, while the agent builds)."""
        if str(version) in ("draft", "", "None"):
            if not last:
                self.result(name)
            p = self.out / name / "model.glb"
        else:
            s = self.saved(name, int(version))
            if not s:
                raise Problem(f"{name} is not in version {version}", 404)
            p = self._vpath(s["v"]) / f"{name}.glb"
        if not p.exists():
            raise Problem(f"{name} has no model: it does not build", 404)
        return p

    def export(self, name: str, fmt: str, version: str | int = "draft") -> Path:
        if fmt not in EXPORTS:
            raise Problem(f"export as one of: {', '.join(EXPORTS)}")
        if fmt == "glb":
            return self.model(name, version)
        if str(version) in ("draft", "", "None"):
            r = self.result(name, exports=(fmt,))
            out = self.out / name
        else:
            src = self._vpath(int(version))
            if not (src / f"{name}.py").exists():
                raise Problem(f"{name} is not in version {version}", 404)
            out = src / "out" / name
            if not (out / f"model.{fmt}").exists():
                raise Problem(f"version {version} of {name} was built without {fmt}: your agent builds that version with "
                              f"--export {fmt} (monet.py build {self.name} {name} --version {int(version)} --export {fmt})", 409)
            r = json.loads((out / "result.json").read_text())
        if not r["ok"]:
            raise Problem(f"{name} does not build: {r.get('error')}", 409)
        return out / f"model.{fmt}"

    # ---- load check (Semmelweis) -------------------------------------------------
    def _load_cache(self) -> dict:
        f = self.out / ".loadcheck.json"
        return json.loads(f.read_text()) if f.exists() else {}

    def _load_cache_write(self, entries: dict, n: int) -> None:
        self.out.mkdir(exist_ok=True)
        cache = self._load_cache()
        key = f"{n}|{json.dumps(runner.versions(), sort_keys=True)}"
        cache = {"key": key, "notes": {**(cache.get("notes", {}) if cache.get("key") == key else {}), **entries}}
        (self.out / ".loadcheck.json").write_text(json.dumps(cache))

    def load_check(self, name: str) -> dict:
        """The saved Note built again from its saved source, with the Monet and kernel this server has now, compared
        with what was saved. The build is the agent's (of the version's files, uploaded); until there is one, the
        load check is "waiting"."""
        with self.lock:
            saved = self.saved(name)
            head = self.head()
            if not saved:
                return {"status": "new", "changes": [], "message": "never saved: nothing to compare with"}
            cache = self._load_cache()
            key = f"{head['n']}|{json.dumps(runner.versions(), sort_keys=True)}"
            if cache.get("key") == key and name in cache.get("notes", {}):
                return {**cache["notes"][name], "version": head["n"]}
            src = self._vpath(head["n"])
            try:
                r = json.loads((src / "out" / name / "result.json").read_text())
            except (OSError, ValueError):
                r = None
            if not self._fresh(r, src):
                return {"status": "waiting", "changes": [], "version": head["n"],
                        "message": f"version {head['n']} of {name} has to be built again with this server's Monet and kernel "
                                   f"(monet.py build {self.name} does that first)"}
            if not r["ok"]:
                lc = {"status": "red", "tolerance": self.tolerance, "changes": [{"what": "build", "level": "red", "why": r.get("error")}]}
            else:
                lc = semmelweis.compare(saved, r, self.tolerance)
            if saved["libs"] != r.get("libs"):
                lc["libs"] = {"saved_with": saved["libs"], "now": r.get("libs")}
            self._load_cache_write({name: lc}, head["n"])
            return {**lc, "version": head["n"]}

    def acknowledge(self, name: str) -> dict:
        """The user has looked at a red or yellow load check. Their door only."""
        with self.lock:
            lc = self.load_check(name)
            lc.pop("version", None)
            lc["acknowledged"] = now()
            self._load_cache_write({name: lc}, self.head()["n"])
            self.touch()
            return lc

    # ---- diff --------------------------------------------------------------------
    def state_of(self, name: str, version: str | int) -> dict | None:
        if str(version) == "draft":
            r = self.result(name)
            return {"fingerprint": r["fingerprint"], "tags": r["tags"]} if r["ok"] else None
        return self.saved(name, int(version))

    def diff(self, name: str, a: str | int, b: str | int = "draft", tol: float | None = None) -> dict:
        from . import diff as differ
        tol = float(tol or self.tolerance)
        sa, sb = self.state_of(name, a), self.state_of(name, b)
        if not sa or not sb:
            raise Problem(f"cannot compare {name} {a} with {b}: one of them has no build", 404)
        out = self.out / ".diff" / f"{name}-{a}-{b}-{tol}"
        pa, pb = self.model(name, a), self.model(name, b)
        stamp = f"{_sha(pa)}{_sha(pb)}"
        summary_file = out / "summary.json"
        if summary_file.exists() and json.loads(summary_file.read_text()).get("stamp") == stamp:
            return json.loads(summary_file.read_text())
        out.mkdir(parents=True, exist_ok=True)
        summary = differ.colour_maps(pa, pb, tol, out / "a.glb", out / "b.glb")
        summary.update(note=name, a=str(a), b=str(b), stamp=stamp, numbers=differ.numbers(sa, sb), tags=differ.tag_changes(sa, sb, tol))
        summary_file.write_text(json.dumps(summary))
        return summary

    def diff_model(self, name: str, a, b, side: str, tol: float | None = None) -> Path:
        self.diff(name, a, b, tol)
        return self.out / ".diff" / f"{name}-{a}-{b}-{float(tol or self.tolerance)}" / ("a.glb" if side == "a" else "b.glb")

    # ---- the whole picture -------------------------------------------------------
    def status(self) -> dict:
        head = self.head()
        rows, times = [], self.took()
        sources = {name: self.read(name) for name in self.files()}
        parsed = {name: notes.parse(src) for name, src in sources.items()}
        note_names = {name for name, d in parsed.items() if d["is_note"]}
        el = lambda name: {k: True for k in ("circuit", "board") if parsed[name].get(k)}      # the Schematic and PCB rooms list these
        for name, src in sources.items():
            if name not in note_names:
                rows.append({"name": name, "kind": "module", **el(name)})
                continue
            r = self.cached(name)
            fresh = self._fresh(r)
            saved_src = (self._vpath(head["n"]) / f"{name}.py") if head else None
            # an assembly is a Note whose build has several parts; before it was ever built, one that says how its
            # parts move (JOINTS) or imports two or more other Notes is taken for one
            assembly = len(r.get("parts") or []) > 1 if r and r.get("ok") else bool(parsed[name]["joints"]) or len(notes.imports(src) & (note_names - {name})) > 1
            rows.append({
                "name": name, "kind": "assembly" if assembly else "note",
                # stale: the agent has not built it since its files changed; its last build is still there to look at
                "state": ("stale" if r else "unbuilt") if not fresh else "error" if not r["ok"] else "built",
                "saved": bool(head and name in head["notes"]),
                "changed": not (saved_src and saved_src.exists() and saved_src.read_text() == src),
                "seconds": (times.get(name) or {}).get("seconds"),      # of its last good build, on the agent's computer
                **el(name),
            })
        # what each one uses: the files it imports, and the Notes its PLACED puts at its snap points (read, never run)
        uses = self._uses(sources, parsed)
        gone = self._let_go(uses)
        for row in rows:
            row["uses"] = sorted(uses[row["name"]])
            if row["name"] in gone:
                row["let_go"] = True      # a design the person let go of: not built, not saved, apart in the tree
        return {"project": self.name, "rev": self.rev, "printer": self.settings.get("printer"), "material": self.settings.get("material"),
                "looks": self.settings.get("looks", {}), "repository": self.settings.get("repository"),
                "animations": self.animations(), "studies": self.studies(),
                "version": head["n"] if head else None, "notes": rows,
                "main": main_of([r for r in rows if not r.get("let_go")], self.name),
                "brief": self.brief_row()}      # PROJECT.md: None until one is written
