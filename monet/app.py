"""The web app: one process. The canvas and its API for the person, the agent's door
(plain HTTP) for their own LLM harness, and the accounts.

People are let in by an admin (monet/auth.py): a username, a card, a password. Each has one
workspace. In the browser it is /w/<username>, behind the login. Their agent, which cannot
log in, comes through /w/<agent key>/agent: the key is in the line the canvas's Terminal
shows them, and it opens only what an agent may do. The key alone opens it (the switch
that used to stand before it, remote control, was taken out: monet/remote.py); a new key closes it.
"""
import contextlib
import inspect
import io
import json
import os
import re
import subprocess
import sys
import time
import urllib.parse
import zipfile
from pathlib import Path

import httpx

from starlette.applications import Starlette
from starlette.concurrency import run_in_threadpool
from starlette.middleware import Middleware
from starlette.middleware.cors import CORSMiddleware
from starlette.requests import Request
from starlette.responses import FileResponse, HTMLResponse, JSONResponse, RedirectResponse, Response
from starlette.routing import Mount, Route, WebSocketRoute
from starlette.staticfiles import StaticFiles
from starlette.websockets import WebSocket

from . import __version__, agent, auth, github, joints as joint_rules, note as notes, remote as remoting, tags as tagging, workspace
from .shares import Shares
from .store import Store, now
from .workspace import EXPORTS, MAX_ARCHIVE, Problem, Workspaces

ROOT = Path(__file__).resolve().parent.parent
CANVAS = ROOT / "canvas"
NO_STORE = {"Cache-Control": "no-store"}


def manual() -> dict[str, str]:
    """Monet's own words, by path, read once at start: the skill (and its scripts) an agent is given, the docs, the
    README. The Docs room shows them beside the project's, read-only."""
    out = {}
    for f in [ROOT / "README.md", *sorted((ROOT / "docs").glob("*.md")), *sorted((ROOT / "skill" / "monet").rglob("*.md")),
              *sorted((ROOT / "skill" / "monet" / "scripts").glob("*.py"))]:
        if f.is_file() and "__pycache__" not in f.parts:
            out[f.relative_to(ROOT).as_posix()] = f.read_text(encoding="utf-8")
    return out


MANUAL = manual()

SHARE_PAGE_HEAD = """<!doctype html><html lang="en" data-skin="cyber"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Monet</title><link href="https://fonts.googleapis.com/css2?family=Rajdhani:wght@500;600;700&family=Share+Tech+Mono&display=swap" rel="stylesheet">
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#040509;color:#c8d3d8;font:500 16px/1.5 Rajdhani,system-ui,sans-serif}
main{max-width:460px;padding:28px 32px;border:1px solid rgba(94,246,255,.34);background:#0b0e16}h1{margin:0 0 6px;color:#f4fbff;font-size:22px;letter-spacing:.06em}
a.go{display:inline-block;margin-top:14px;padding:9px 18px;border:1px solid #5ef6ff;color:#5ef6ff;text-decoration:none;font-weight:700;letter-spacing:.06em;text-transform:uppercase}
a.go:hover{background:rgba(94,246,255,.1)}p.muted{color:#63727b;font-size:14px}p.err{color:#ff6b6b}</style></head><body><main>"""


def share_signin(there: str, configured: bool, why: str = "") -> str:
    from html import escape
    if not configured:
        return SHARE_PAGE_HEAD + "<h1>MONET · a shared study</h1><p>Signing in with GitHub is not set up on this server yet: the study can be watched, but no note left on it.</p></main></body></html>"
    return (SHARE_PAGE_HEAD + "<h1>MONET · a shared study</h1><p>Signing in with GitHub is only for leaving notes on a shared study,"
            " which you write as issues on GitHub. Watching it needs no sign-in.</p>" + (f'<p class="err">{escape(why)}</p>' if why else "")
            + (f'<a class="go" href="{escape(there)}">Sign in with GitHub</a>' if there else "")
            + '<p class="muted">Monet asks GitHub only who you are (your public profile) and keeps nothing of yours but a cookie in this browser.</p></main></body></html>')


SHARE_GONE = SHARE_PAGE_HEAD + "<h1>MONET</h1><p>This link does not open anything (any more): ask whoever shared it for a new one.</p></main></body></html>"


def version() -> dict:
    commit = os.environ.get("COMMIT", "")
    if not commit:
        try:
            commit = subprocess.run(["git", "rev-parse", "--short", "HEAD"], cwd=ROOT, capture_output=True, text=True, timeout=5).stdout.strip()
        except (OSError, subprocess.SubprocessError):
            commit = ""
    return {"name": "Monet", "version": __version__, "commit": commit or "unknown",
            # AGPL: whoever can reach an instance must be able to reach its source
            "source": os.environ.get("MONET_SOURCE_URL", "https://github.com/KKallas/Claude-Monet"),
            "license": "AGPL-3.0-or-later", "note": os.environ.get("MONET_NOTE", "")}


# A deploy on its way: as soon as a push starts its run, deploy.yml writes data/coming.json, {"commit", "since",
# "whole": true, "stage": "testing"} (deploy/coming.sh), and says "building" when the tests have passed. Until that
# commit is the one running, /api/version says so, with how long it should take: the middle of the last few deploys,
# timed here as each one comes up. A note without "whole" is one left when the building started (as before
# 2026-11-14, and by push-image.sh from a laptop): those are timed apart, they are a quarter as long.
DEPLOY_GUESS = 240      # seconds, until there are deploys to go by: the building alone
DEPLOY_GUESS_WHOLE = 8 * 60      # and with the tests before it (2026-11-14: about 3 minutes of tests since the server draws no video, 4 of building)
DEPLOY_STALE = 40 * 60      # a note older than this is a deploy that never came


def deploy_times(data: Path, whole: bool = False) -> list[int]:
    try:
        return [int(t) for t in json.loads((data / ("deploys-whole.json" if whole else "deploys.json")).read_text())]
    except (OSError, ValueError, TypeError):
        return []


def coming(data: Path, running: str) -> dict | None:
    try:
        note = json.loads((data / "coming.json").read_text())
        commit, since = str(note["commit"]), float(note["since"])
    except (OSError, ValueError, KeyError, TypeError):
        return None
    if commit == running or not 0 <= time.time() - since < DEPLOY_STALE:
        return None
    whole = note.get("whole") is True
    times = sorted(deploy_times(data, whole))
    return {"commit": commit, "since": since, "expect": times[len(times) // 2] if times else DEPLOY_GUESS_WHOLE if whole else DEPLOY_GUESS,
            "now": time.time(), "stage": note.get("stage") if note.get("stage") in ("testing", "building") else "building"}


def arrived(data: Path, running: str) -> None:
    """At start: if this is the deploy the note announced, keep how long it took and let the note go."""
    try:
        note = json.loads((data / "coming.json").read_text())
        if note["commit"] != running:
            return
        took = time.time() - float(note["since"])
    except (OSError, ValueError, KeyError, TypeError):
        return
    if 0 < took < DEPLOY_STALE:
        whole = note.get("whole") is True
        (data / ("deploys-whole.json" if whole else "deploys.json")).write_text(json.dumps((deploy_times(data, whole) + [round(took)])[-8:]))
    with contextlib.suppress(OSError):
        (data / "coming.json").unlink()


class Fresh(StaticFiles):
    """The canvas's own files. The browser asks every time whether its copy is still current (a 304 when it is), so
    a deploy is never hidden behind an old script."""

    def file_response(self, *args, **kwargs):
        response = super().file_response(*args, **kwargs)
        response.headers["Cache-Control"] = "no-cache"
        return response


def base_url(headers, scheme: str = "http") -> str:
    fixed = os.environ.get("MONET_BASE_URL", "").rstrip("/")
    if fixed:
        return fixed
    proto = (headers.get("x-forwarded-proto") or scheme).split(",")[0].strip()
    return f"{proto}://{headers.get('host', 'localhost')}"


def coerce(value, annotation):
    """A query string only has text: read it as what the tool's argument is."""
    if not isinstance(value, str):
        return value
    kind = str(annotation)
    low = value.strip().lower()
    if "bool" in kind and low in ("true", "false", "1", "0", "yes", "no"):
        return low in ("true", "1", "yes")
    if "float" in kind:
        if low in ("", "none", "null"):
            return None
        try:
            return float(value)
        except ValueError:
            raise Problem(f"{value!r} is not a number")
    if "int" in kind:
        try:
            return int(low)
        except ValueError:
            raise Problem(f"{value!r} is not a whole number")
    if "dict" in kind:
        if low in ("", "none", "null"):
            return None
        try:
            return json.loads(value)
        except ValueError:
            raise Problem(f"{value[:80]!r} is not JSON")
    return value


# what the agent's builder is made of: Monet's own modules that build a Note, as this server has them
BUILDER_MODULES = ("__init__", "build", "runner", "derive", "rays", "tags", "joints", "semmelweis", "note", "materials", "split",
                   "circuit", "pcb", "eagle", "footprints")      # a board is built from its BOARD (pcb.build); eagle.py brings a design in (monet.py eagle)
BUILDER_PINS = ("build123d", "cadquery-ocp-novtk", "numpy", "manifold3d")


def builder_script() -> str:
    """scripts/builder.py of the skill: a script uv runs in an environment of its own, with exactly the CAD kernel and
    libraries this server has (a build made with others is not taken: Project.accept_build)."""
    from importlib.metadata import PackageNotFoundError, version as installed
    pins = []
    for name in BUILDER_PINS:
        try:
            pins.append(f'#     "{name}=={installed(name)}",')
        except PackageNotFoundError:
            pass
    py = f"{sys.version_info.major}.{sys.version_info.minor}"      # the server's own: its pins are for it
    return f"""# /// script
# requires-python = "=={py}.*"
# dependencies = [
{chr(10).join(pins)}
# ]
# ///
\"\"\"Monet's builder, as the server this skill came from has it: builds Notes here, on the user's computer.

    uv run --script builder.py <project dir> <out dir> [--export stl,3mf,step] <note> [<note> ...]

monet.py build runs it; you need not. It prints one line of JSON per Note.
\"\"\"
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "lib"))
from monet.build import main  # noqa: E402

main()
"""


def tool_docs() -> dict:
    out = {}
    for name, fn in agent.TOOLS.items():
        params = [p for k, p in inspect.signature(fn).parameters.items() if k != "c"]
        out[name] = {"args": {p.name: ("required" if p.default is inspect.Parameter.empty else f"default {p.default!r}") for p in params},
                     "changes_things": name not in agent.READ_ONLY, "doc": inspect.cleandoc(fn.__doc__)}
    return out


def docs(base: str) -> str:
    """The API, written for an LLM that was only given this address."""
    tools = []
    for name, d in tool_docs().items():
        args = ", ".join(f"{k} ({v})" for k, v in d["args"].items()) or "no arguments"
        tools.append(f"### {name}{'  (changes things)' if d['changes_things'] else ''}\n\n{d['doc']}\n\nArguments: {args}\n")
    return f"""# Monet API

Monet is a CAD workspace for 3D-printed parts. You (an LLM agent) write each part as a small Python file, a
"Note", using build123d, and build it on the user's computer. This server keeps the Notes and what you built of
them, measures, runs the user's checks, draws pictures, keeps saved versions and serves files for printing. It never
runs a Note. The human watches in a browser canvas and clicks the faces they mean.

You need a shell: building needs Python, with the same Monet and CAD kernel as this server, on the user's
computer. The user's agent key, in the address, is your access to their workspace.

## 1. Your address

You need the user's **agent link**. It looks like {base}/w/AGENT-KEY and it is in the one line their canvas shows
under "Terminal" (people are let into an instance by its admin; there is no way to sign up from here). Where that
line was run, Monet local has it already: `MONET_URL` is set in its terminals, and kept in ~/.config/monet/link. If
you were not given one, ask for it. Treat it as a password: it is theirs, do not show it to anyone else or put
it where others can read it. Below, KEY stands for the agent key in that link: put the real one in its place.

## 2. Call tools

    POST {base}/w/KEY/agent/TOOL          with a JSON object of arguments (Content-Type: application/json)

Answers are JSON; a mistake of yours comes back with its HTTP status and {{"error": "what was wrong"}}.

## 3. Building

The skill ({base}/skill.zip; the canvas's one line fetches it by itself) has `scripts/monet.py`. It needs
`uv` (https://docs.astral.sh/uv/), which fetches Python, Monet's builder and the CAD kernel, pinned to this server's:

    python scripts/monet.py push PROJECT note.py      send the Note, build it and what uses it here, upload: the report
    python scripts/monet.py build PROJECT [NOTE…]     build what is not built for its source as it is (and, first, a
                                                      saved version the load check is waiting for), and upload it

A Note that is not built for its source as it is says so: `state` "stale" or "unbuilt", and `waiting` says what to
run. What a build leaves goes up as a zip, by POST to {base}/w/KEY/upload/PROJECT/NOTE (?version=N for a saved
version): result.json, faces.json, model.glb and any model.stl, model.3mf, model.step. The server takes it only if it
is a build of the files it has, with its own Monet and kernel.

**The canvas they have open.** `screen`, `goto` and `view` reach the canvas the user has open in a browser (`status`
lists the pages): what it shows, a picture of it, and taking it somewhere. You change the project only with the
tools, never in their page. The link works for as long as its key is the user's current one.

Pictures: `look` answers with `image`, the address of a PNG. Fetch it and look at it.
Files: `export` answers with `url`, the address of the 3MF / STL / STEP / GLB. Both addresses carry the agent
key. The `canvas` links in the answers are for the user: they open in a browser, behind their login.

Start with `guide` (the Note format, tags, checks, the loop to follow, the rules that are not yours to bend),
then `status`.

## 4. The rules in one breath

Read a Note before you edit it. Send the whole file, then build it. Look at the picture, do not assume. A red check means
fix the geometry, never the check: checks belong to the user (you can add one, not change or remove one). Save
only when everything is green. If the load check of a saved Note is red, stop and tell the user. If you can
write files and run git on the user's computer, keep the Notes in a local folder and commit after every
successful save: the history is theirs.

## Tools

{chr(10).join(tools)}
## Also

- `GET {base}/w/KEY/agent` lists the tools as JSON.
- What only the person can do, logged in at their canvas: change or remove a check, acknowledge a load check,
  delete a Note, let go of the project's main. The agent key does not open those.
- Source: {version()["source"]} ({version()["license"]}).
"""


def create_app(storage: str | Path, data: str | Path | None = None, max_users: int = 20, templates: str | Path | None = None,
               profiles: str | Path | None = None) -> Starlette:
    workspaces = Workspaces(storage, templates or ROOT / "notes", profiles or ROOT / "profiles")
    store = Store(data if data is not None else Path(storage).resolve().parent / "data")
    remote = remoting.Remote(store)
    admin = auth.ensure_admin(store)
    secret = auth.session_secret(store)
    throttle = auth.Throttle()
    info = version()
    shares = Shares(store.dir)      # share links of studies, by the sha of their token (shares.py)
    arrived(store.dir, info["commit"])

    def caller(ws, owner, headers, scheme="http") -> agent.Caller:
        base = base_url(headers, scheme)
        return agent.Caller(ws, f"{base}/w/{owner['key']}", f"{base}/w/{owner['username']}", owner, remote, changed(owner))

    def changed(owner):
        """What an agent changed, or tried in the canvas: in the audit log, for the admin's eye."""
        def told(tool, args, result):
            store.log(type="agent", user=owner["username"], tool=tool, project=args.get("project") or args.get("name"), note=args.get("note"),
                      **({"version": result["version"]} if tool == "save" and result.get("saved") else {}),
                      **({"made": result["project"]} if tool == "project_of" else {}))
        return told

    def me(request: Request) -> dict | None:
        return auth.identify(store, secret, request.cookies, request.headers.get("authorization"))[0]

    def secure(request: Request) -> bool:
        return (request.headers.get("x-forwarded-proto") or request.url.scheme).split(",")[0].strip() == "https"

    def seen(owner: dict) -> None:
        """When this user's agent was last here: for the admin's eye. Written at most once a minute."""
        stamp = now()
        if (owner.get("lastAgent") or "")[:16] != stamp[:16]:
            owner["lastAgent"] = stamp
            store.save_user(owner)

    # ---- helpers ------------------------------------------------------------------
    async def body_of(request: Request):
        if request.method not in ("POST", "PUT"):
            return {}
        if "zip" in request.headers.get("content-type", ""):      # a project as an archive, or a build: bytes, and only so many
            got = bytearray()
            async for chunk in request.stream():
                got += chunk
                if len(got) > MAX_ARCHIVE:
                    raise Problem(f"that archive is bigger than a project may be ({MAX_ARCHIVE // 1_000_000} MB)", 413)
            return {"_zip": bytes(got)}
        raw = await request.body()
        if not raw:
            return {}
        try:
            body = json.loads(raw)
        except json.JSONDecodeError:
            raise Problem("the body is not JSON")
        if not isinstance(body, dict):
            raise Problem("the body must be a JSON object")
        return body

    def inside(request, owner, fn):
        """Run fn(request, ws, body) in the workspace of `owner`, off the event loop; a Problem is the caller's."""
        async def go():
            try:
                body = await body_of(request)
                request.state.owner = owner
                out = await run_in_threadpool(lambda: fn(request, workspaces.of(owner["id"], owner["name"]), body))
            except Problem as e:
                return JSONResponse({"error": str(e), **getattr(e, "extra", {})}, e.status)
            return out if isinstance(out, Response) else JSONResponse(out, headers=NO_STORE)
        return go()

    def api(fn):
        """The person's door: /w/<username>/…, behind the login. Theirs, or an admin looking in."""
        async def endpoint(request: Request):
            user = me(request)
            if user is None:
                return JSONResponse({"error": "log in first", "login": True}, 401)
            owner = auth.find_by_username(store, request.path_params["wid"])
            if owner is None or (owner["id"] != user["id"] and user["role"] != "admin"):
                return JSONResponse({"error": "no such workspace"}, 404)
            request.state.me = user
            return await inside(request, owner, fn)
        return endpoint

    def door(fn):
        """The agent's door: /w/<agent key>/…. The key says whose agent it is; it opens only what an agent may do."""
        async def endpoint(request: Request):
            owner = auth.find_by_key(store, request.path_params["wid"])
            if owner is None:
                return JSONResponse({"error": "this agent link is not valid (any more): ask the user for the line their canvas shows now, under Terminal"}, 404)
            seen(owner)
            return await inside(request, owner, fn)
        return endpoint

    def note_of(request, ws):
        return ws.project(request.path_params["project"]), request.path_params["note"]

    # ---- pages --------------------------------------------------------------------
    def page(name: str) -> HTMLResponse:
        """A page with its files named under this build's commit: after a deploy they are new addresses, which no
        browser has an old copy of."""
        html = (CANVAS / name).read_text(encoding="utf-8").replace('"/static/', f'"/static/{info["commit"]}/')
        return HTMLResponse(html, headers=NO_STORE)

    async def home(request: Request):
        user = me(request)
        return RedirectResponse(f"/w/{user['username']}" if user else "/login", 302)

    async def login_page(_request: Request):
        return page("login.html")

    async def users_page(request: Request):
        user = me(request)
        if user is None:
            return RedirectResponse("/login?next=/users", 302)
        if user["role"] != "admin":
            return RedirectResponse(f"/w/{user['username']}", 302)
        return page("users.html")

    async def canvas(request: Request):
        user, wid = me(request), request.path_params["wid"]
        if user is None:
            return RedirectResponse(f"/login?next=/w/{wid}", 302)
        owner = auth.find_by_username(store, wid)
        if owner is None or (owner["id"] != user["id"] and user["role"] != "admin"):
            return RedirectResponse(f"/w/{user['username']}", 302)
        return page("index.html")

    async def get_version(_request: Request):
        return JSONResponse({**info, "templates": workspaces.template_names(), "coming": coming(store.dir, info["commit"])}, headers=NO_STORE)

    async def skill_zip(_request: Request):
        """The skill (skill/monet/), with the builder the agent builds with (this server's own Monet, and the kernel
        pinned to this server's: builder_script()). For anyone: there is no key in it."""
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
            for f in sorted((ROOT / "skill" / "monet").rglob("*")):
                if f.is_file() and "__pycache__" not in f.parts:
                    z.write(f, Path("monet") / f.relative_to(ROOT / "skill" / "monet"))
            z.writestr("monet/scripts/builder.py", builder_script())
            for name in BUILDER_MODULES:
                z.write(ROOT / "monet" / f"{name}.py", f"monet/lib/monet/{name}.py")
            z.write(CANVAS / "symbols.json", "monet/lib/canvas/symbols.json")      # the devices of a schematic: circuit.py reads them there
        return Response(buf.getvalue(), media_type="application/zip",
                        headers={**NO_STORE, "Content-Disposition": 'attachment; filename="monet-skill.zip"'})

    async def start_script(_request: Request):
        """What the canvas's one line runs on the person's computer (uv run https://host/start.py <agent link> <project>):
        it fetches /skill.zip and starts Monet local. For anyone: there is no key in it."""
        return Response((ROOT / "skill" / "monet" / "scripts" / "start.py").read_bytes(), media_type="text/x-python; charset=utf-8", headers=NO_STORE)

    # ---- logging in (from Adam Designer) ------------------------------------------
    def fail(e: auth.HttpError):
        return JSONResponse({"error": e.message, **e.extra}, e.status, headers=NO_STORE)

    async def card_info(request: Request):
        """What the login page shows for a card: whose it is, and whether to ask for their password or have them choose one."""
        user = auth.find_by_card(store, request.path_params["card"])
        if not user:
            return JSONResponse({"error": "this card is not valid any more: ask an admin for a new one"}, 404)
        return JSONResponse({"username": user["username"], "name": user["name"], "hasPassword": bool(user.get("password"))}, headers=NO_STORE)

    async def do_login(request: Request):
        try:
            body = await request.json()
        except json.JSONDecodeError:
            body = {}
        try:
            user = await run_in_threadpool(auth.login, store, throttle, request.client.host if request.client else "?",
                                           body.get("card"), body.get("username"), body.get("password"))
        except auth.HttpError as e:
            return fail(e)
        return JSONResponse({"ok": True, "user": auth.public_user(user), "home": f"/w/{user['username']}"},
                            headers={**NO_STORE, "Set-Cookie": auth.session_cookie(secret, user, secure(request))})

    async def do_logout(request: Request):
        return JSONResponse({"ok": True}, headers={"Set-Cookie": auth.CLEAR_COOKIE})

    async def whoami(request: Request):
        """Every page asks this on load, so renewing the cookie here means you stay logged in for as long as you
        keep using the app, not a year from login."""
        user, via_cookie = auth.identify(store, secret, request.cookies, request.headers.get("authorization"))
        headers = {**NO_STORE, **({"Set-Cookie": auth.session_cookie(secret, user, secure(request))} if user and via_cookie else {})}
        return JSONResponse({"user": auth.public_user(user), "home": f"/w/{user['username']}" if user else None}, headers=headers)

    async def change_password(request: Request):
        """Changing your own password ends your other sessions, and keeps this one."""
        user = me(request)
        if user is None:
            return JSONResponse({"error": "log in first", "login": True}, 401)
        body = await request.json()
        if not auth.check_password(user, body.get("current")):
            return JSONResponse({"error": "the current password is wrong"}, 401)
        problem = auth.password_problem(body.get("password"))
        if problem:
            return JSONResponse({"error": problem}, 400)
        user["password"] = auth.hash_password(str(body["password"]))
        user["passwordSetAt"] = now()
        user["session"] = (user.get("session") or 1) + 1
        store.save_user(user)
        store.log(type="password-change", user=user["username"], who=user["username"])
        return JSONResponse({"ok": True}, headers={"Set-Cookie": auth.session_cookie(secret, user, secure(request))})

    # ---- the users, admins only (from Adam Designer) -------------------------------
    def admins(fn):
        async def endpoint(request: Request):
            user = me(request)
            if user is None:
                return JSONResponse({"error": "log in first", "login": True}, 401)
            if user["role"] != "admin":
                return JSONResponse({"error": "only an admin can do that"}, 403)
            target = None
            if "id" in request.path_params:
                target = store.users.get(request.path_params["id"])
                if target is None:
                    return JSONResponse({"error": "no such user"}, 404)
            try:
                body = await body_of(request)
                return await fn(request, user, target, body)
            except auth.HttpError as e:
                return fail(e)
            except Problem as e:
                return JSONResponse({"error": str(e), **getattr(e, "extra", {})}, e.status)
        return endpoint

    def shown(u: dict) -> dict:
        ws = workspaces.get(u["id"])
        return {**auth.public_user(u, True), "projects": ws.projects() if ws else []}

    async def list_users(_request, _user, _target, _body):
        users = sorted(store.users.values(), key=lambda u: (not u.get("builtin"), u["username"]))
        return JSONResponse({"users": [shown(u) for u in users], "max": max_users, "log": store.tail(60)[::-1]}, headers=NO_STORE)

    async def add_user(_request, user, _target, body):
        new = auth.make_user(store, body.get("username"), body.get("name"), body.get("role"), limit=max_users)
        await run_in_threadpool(workspaces.of, new["id"], new["name"])      # their workspace, with the samples in it
        store.log(type="user-new", user=new["username"], role=new["role"], who=user["username"])
        return JSONResponse({"ok": True, "user": shown(new)})

    async def edit_user(_request, user, target, body):
        """Name and role. The username stays: it is what the log remembers, and it is in their address."""
        if body.get("name") is not None:
            target["name"] = str(body["name"]).strip()[:80] or target["username"]
        if body.get("role") is not None:
            if target.get("builtin") and body["role"] != "admin":
                raise auth.HttpError(400, "the built-in admin stays an admin")
            target["role"] = "admin" if body["role"] == "admin" else "user"
        store.save_user(target)
        store.log(type="user-edit", user=target["username"], role=target["role"], who=user["username"])
        return JSONResponse({"ok": True, "user": shown(target)})

    async def reset_user(_request, user, target, _body):
        """Forgot the password: clear it and sign them out everywhere. Their card then asks for a new one, exactly
        like the first time."""
        target["password"] = None
        target["session"] = (target.get("session") or 1) + 1
        store.save_user(target)
        store.log(type="user-reset", user=target["username"], who=user["username"])
        return JSONResponse({"ok": True, "user": shown(target)})

    async def recard_user(_request, user, target, _body):
        """Lost card: a new code, so the old link stops working."""
        target["card"] = str(__import__("uuid").uuid4())
        store.save_user(target)
        store.log(type="user-card", user=target["username"], who=user["username"])
        return JSONResponse({"ok": True, "user": shown(target)})

    async def rekey_user(_request, user, target, _body):
        """Their agent link got out, or their agent should stop: a new key, so the old link stops working."""
        target["key"] = auth.new_key()
        store.save_user(target)
        store.log(type="user-key", user=target["username"], who=user["username"])
        return JSONResponse({"ok": True, "user": shown(target)})

    async def delete_user(_request, user, target, _body):
        if target.get("builtin"):
            raise auth.HttpError(400, "the built-in admin cannot be deleted")
        if target["id"] == user["id"]:
            raise auth.HttpError(400, "you cannot delete yourself")
        store.delete_user(target["id"])      # their folder stays on the disk: storage/<id>
        shares.close_all(target["id"])
        store.log(type="user-delete", user=target["username"], id=target["id"], who=user["username"])
        return JSONResponse({"ok": True})

    async def card_svg(request, _user, target, _body):
        """The card's QR: a login link. Admins only, because it is half of a login."""
        import segno
        out = io.BytesIO()
        segno.make(f"{base_url(request.headers, request.url.scheme)}/login?card={target['card']}", error="m").save(out, kind="svg", border=0, xmldecl=False, svgns=True, scale=4)
        return Response(out.getvalue(), media_type="image/svg+xml", headers=NO_STORE)

    # ---- the canvas API (the person) ----------------------------------------------
    def state(request, ws, _body):
        owner, user, base = request.state.owner, request.state.me, base_url(request.headers, request.url.scheme)
        return {"workspace": {"name": owner["name"], "username": owner["username"]}, "me": auth.public_user(user),
                "projects": ws.projects(), "templates": ws.all.template_names(),
                "base": f"{base}/w/{owner['username']}", "agent": f"{base}/w/{owner['key']}", "origin": base, "version": info,
                "mine": owner["id"] == user["id"]}      # their own workspace: this page is the one their agent may look at

    async def remote_tab(websocket: WebSocket):
        """An open canvas of the person: their agent may look at it and take it somewhere."""
        user = auth.identify(store, secret, websocket.cookies, websocket.headers.get("authorization"))[0]
        origin = websocket.headers.get("origin")
        if (user is None or user["username"] != websocket.path_params["wid"]
                or (origin and urllib.parse.urlsplit(origin).netloc != websocket.headers.get("host"))):
            await websocket.close(code=4003)      # before it is accepted: refused
            return
        await remote.serve(websocket, user)

    def view_png(request, _ws, _body):
        png = remote.pictures.get(request.state.owner["id"])
        if png is None:
            raise Problem("no picture yet: call the tool view first", 404)
        return Response(png, media_type="image/png", headers=NO_STORE)

    def new_key(request, _ws, _body):
        """A new agent key for this workspace: the old agent link stops working at once."""
        owner = request.state.owner
        owner["key"] = auth.new_key()
        store.save_user(owner)
        store.log(type="user-key", user=owner["username"], who=request.state.me["username"])
        return {"agent": f"{base_url(request.headers, request.url.scheme)}/w/{owner['key']}"}

    def new_project(_request, ws, body):
        p = ws.create_project(str(body.get("name", "")), str(body.get("template", "")))
        return {"project": p.name}

    def list_projects(_request, ws, _body):
        return {"projects": ws.listing()}

    def upload_project(request, ws, body):
        """A project from an archive that was downloaded here, or from another Monet."""
        if "_zip" not in body:
            raise Problem("send the archive as the body, with Content-Type: application/zip")
        p, left_out = ws.import_project(request.query_params.get("name", ""), body["_zip"])
        store.log(type="project-upload", user=request.state.owner["username"], project=p.name, who=request.state.me["username"])
        return {"project": p.name, "left_out": left_out}

    def delete_project(request, ws, _body):
        name = request.path_params["project"]
        ws.delete_project(name)
        shares.close_all(request.state.owner["id"], name)
        store.log(type="project-delete", user=request.state.owner["username"], project=name, who=request.state.me["username"])
        return {"deleted": name, "projects": ws.projects()}

    def project_of(request, ws, body):
        """A design of this project made a project of its own, named as its Note, its checks copied as they are (the
        agent's project_of does the same: no check can be changed or removed at its door, in the new project either)."""
        source, top = request.path_params["project"], str(body.get("note") or "")
        p = ws.project_of(source, top)
        store.log(type="project-of", user=request.state.owner["username"], project=p.name, source=source, who=request.state.me["username"])
        return {"project": p.name, "notes": p.files()}

    def archive(request, ws, _body):
        p = ws.project(request.path_params["project"])
        return Response(p.archive(), media_type="application/zip", headers={**NO_STORE, "Content-Disposition": f'attachment; filename="{p.name}.zip"'})

    def project(request, ws, _body):
        p = ws.project(request.path_params["project"])
        return {**p.status(), "versions": p.versions(), "tolerance": p.tolerance,
                "profiles": {"printers": ws.all.profiles_of("printers"), "materials": ws.all.profiles_of("materials")},
                "materials": p.materials()}      # each with its files: the canvas compiles their shaders (canvas/surface.js)

    def put_profile(request, ws, body):
        """The project's printer and material, chosen in the canvas."""
        p = ws.project(request.path_params["project"])
        return p.set_profile(body.get("printer") or None, body.get("material") or None)

    def looks(request, ws, body):
        p = ws.project(request.path_params["project"])
        return {"looks": p.set_look(list(body.get("names") or []), body.get("material"), body.get("color", ""))}

    def rev(request, ws, _body):
        p = ws.project(request.path_params["project"])
        return {"rev": p.rev}

    def all_checks(request, ws, _body):
        """Every Note's checks, as kept: what the canvas's Find looks through, and what a check is changed from."""
        p = ws.project(request.path_params["project"])
        return {"rev": p.rev, "checks": p.all_checks()}

    def get_brief(request, ws, _body):
        """The project's brief (PROJECT.md): the project in words, for whoever picks it up next. The agent reads and
        writes the same file through its own door (the tools brief and write_brief)."""
        name = request.path_params["project"]
        page = f"{base_url(request.headers, request.url.scheme)}/w/{request.state.owner['username']}#{name}"
        return ws.project(name).brief(page)

    def put_brief(request, ws, body):
        return ws.project(request.path_params["project"]).write_brief(body.get("text"))

    def list_docs(request, ws, _body):
        """The project's Markdown (PROJECT.md first, then its docs and its own skills): what the Docs room lists."""
        p = ws.project(request.path_params["project"])
        return {"project": p.name, "docs": p.docs(), "notes": p.files(), "boms": p.boms()}

    def get_doc(request, ws, _body):
        return ws.project(request.path_params["project"]).doc(request.path_params["path"])

    def put_doc(request, ws, body):
        """A doc, the whole of it; `was` (the sha it was read with) keeps another's change meanwhile from being lost."""
        p, path = ws.project(request.path_params["project"]), request.path_params["path"]
        if request.method == "DELETE":
            return p.write_doc(path, "", body.get("was"))
        return p.write_doc(path, body.get("text"), body.get("was"))

    def put_source(request, ws, body):
        """A Note's source, from the Docs room: written, never run. It waits for a build (Monet local makes one) as
        after any change in the canvas. `was`: the sha it was read with, as for a doc."""
        p, name = note_of(request, ws)
        source = body.get("source")
        if not isinstance(source, str):
            raise Problem("a Note is text (Python)")
        with p.lock:
            if p._path(name).exists():
                now = p.read(name)
                if body.get("was") is not None and workspace.sha(now) != body.get("was"):
                    raise Problem(f"{name}.py was changed meanwhile (by the agent, or in another window)", 409, current={"text": now, "sha": workspace.sha(now)})
                if p.is_note(name) and p.saved(name):
                    lc = p.load_check(name)
                    if lc["status"] == "red" and not lc.get("acknowledged"):
                        raise Problem(f"the load check of {name} is red: look at it and acknowledge it first (Part room, Versions)", 409)
            out = p.write(name, source.replace("\r\n", "\n"), report=False)
        return {**out, "sha": workspace.sha(p.read(name))}

    def get_electronics(request, ws, _body):
        """A Note's circuit and board (CIRCUIT, BOARD, COPPER) and what is said of them: the Schematic and PCB rooms."""
        p, name = note_of(request, ws)
        return p.electronics(name)

    def put_electronics(request, ws, body):
        """The circuit, the board or its copper as the person changed it in the canvas (each whole; what is left out
        stays). `was`: the sha it was read with. A red load check is looked at first, as for the source."""
        p, name = note_of(request, ws)
        if p.is_note(name) and p.saved(name):
            lc = p.load_check(name)
            if lc["status"] == "red" and not lc.get("acknowledged"):
                raise Problem(f"the load check of {name} is red: look at it and acknowledge it first (Part room, Versions)", 409)
        return p.set_electronics(name, body.get("circuit"), body.get("board"), body.get("copper"), body.get("was"))

    def sync_electronics(request, ws, body):
        """The schematic's parts and nets onto the board (PCB room, From schematic): `pcb.sync`."""
        p, name = note_of(request, ws)
        if p.is_note(name) and p.saved(name):
            lc = p.load_check(name)
            if lc["status"] == "red" and not lc.get("acknowledged"):
                raise Problem(f"the load check of {name} is red: look at it and acknowledge it first (Part room, Versions)", 409)
        return p.sync_electronics(name, body.get("was"))

    def new_electronics(request, ws, body):
        return ws.project(request.path_params["project"]).new_electronics(str(body.get("name") or ""))

    def manual_list(_request, _ws, _body):
        """Monet's own words, to read beside the project's: the skill an agent is given, its scripts, and the docs.
        Read-only: every user and every agent has the same."""
        return {"files": [{"path": k, "bytes": len(v)} for k, v in MANUAL.items()]}

    def manual_file(request, _ws, _body):
        path = request.path_params["path"]
        if path not in MANUAL:      # from the list made at start, never a path joined from the request
            raise Problem(f"no such file of Monet's: {path}", 404)
        return {"path": path, "text": MANUAL[path], "readonly": True}

    # ---- sharing a study: a link to watch it, for anyone who has it; notes need GitHub (shares.py, github.py) ----
    def share_study(request, ws, _body):
        """GET: whether the study is shared, and its link. POST: a new link (the one before stops working). DELETE:
        the link closed. The person's door only: the link is never in the share door's answers."""
        p, name, owner = ws.project(request.path_params["project"]), request.path_params["study"], request.state.owner
        if name not in p.studies():
            raise Problem(f"no study {name!r} in {p.name}", 404)
        sid = p.study_id(name)      # the link holds the study by its id: renamed, it still opens it
        out = {"project": p.name, "study": name, "github": github.configured() is not None, "repository": p.settings.get("repository")}
        if request.method == "POST":
            shares.make(owner["id"], p.name, sid)
            store.log(type="share", user=owner["username"], project=p.name, study=name, who=request.state.me["username"])
        if request.method == "DELETE":
            shares.close(owner["id"], p.name, sid)
            store.log(type="unshare", user=owner["username"], project=p.name, study=name, who=request.state.me["username"])
        kept = shares.of(owner["id"], p.name, sid)
        token = kept.pop("token", None) if kept else None
        return {**out, "shared": kept, "link": f"{base_url(request.headers, request.url.scheme)}/s/{token}" if token else None}

    def put_repository(request, ws, body):
        """The project's GitHub repository (owner/name): where the share page's notes are opened as issues."""
        return {"repository": ws.project(request.path_params["project"]).set_repository(body.get("repository"))}

    def put_let_go(request, ws, body):
        """Designs the person went through and let go of ({notes, let_go: true}), or brought back (let_go: false): not
        built, not waited for by a save, not in the versions after it. The main too, which the agent's let_go may not."""
        p = ws.project(request.path_params["project"])
        got = p.set_let_go(body.get("notes") or [], body.get("let_go", True) is not False)
        store.log(type="let-go", user=request.state.owner["username"], project=p.name, notes=got["let_go"], who=request.state.me["username"])
        return got

    def shared(fn, page_too=False):
        """The share door: /s/<token>/…, for anyone who has the link (GitHub only to write a note). It opens one study of one
        project, as built and played, and nothing else: no source, no check, no other Note, nothing to change."""
        async def endpoint(request: Request):
            token = request.path_params["token"]
            link = shares.find(token)
            owner = store.users.get(link["user"]) if link else None
            if not owner:
                return (HTMLResponse(SHARE_GONE, 404) if page_too else JSONResponse({"error": "this link does not open anything (any more)"}, 404))
            who = github.viewer(secret, request.cookies)      # None: watching needs no sign-in, only a note does (share.js)
            ws = workspaces.of(owner["id"], owner["name"])
            try:
                p = ws.project(link["project"])
                found = p.study_by_id(link["study"])      # by its id: under whatever name it has now
                if found is None:
                    raise Problem("the study shared here is not there any more", 404)
                name, study = found
                of = study.get("of") or name
                if request.path_params.get("project", p.name) != p.name or request.path_params.get("note", of) != of:
                    raise Problem("not shared here", 404)
                out = await run_in_threadpool(lambda: fn(request, p, name, study, of, who, owner))
            except Problem as e:
                return JSONResponse({"error": str(e)}, e.status)
            return out if isinstance(out, Response) else JSONResponse(out, headers=NO_STORE)
        return endpoint

    def share_page(_request, *_):
        return HTMLResponse(page("index.html").body.decode().replace("<body>", '<body data-share="1">', 1), headers=NO_STORE)

    def share_state(request, p, study_name, study, of, who, owner):
        base = base_url(request.headers, request.url.scheme)
        login = who["login"] if who else None
        return {"workspace": {"name": owner["name"], "username": ""}, "me": {"username": f"github:{login}" if login else "", "name": login or "", "role": "viewer"},
                "projects": [p.name], "templates": [], "base": "", "agent": "", "origin": base, "version": info, "mine": False,
                "share": {"project": p.name, "study": study_name, "note": of, "repository": p.settings.get("repository"), "viewer": login,
                          "link": f"{base}/s/{request.path_params['token']}",
                          "signin": f"/auth/github?next=/s/{request.path_params['token']}" if github.configured() else None}}

    def share_project(request, p, study_name, study, of, who, owner):
        st = p.status()
        mats = {k: {"name": m["name"], "own": m["own"], "files": {"shader.glsl": m["files"].get("shader.glsl", "")}} for k, m in p.materials().items()}
        return {"project": p.name, "rev": st["rev"], "printer": st["printer"], "material": st["material"], "looks": st["looks"], "materials": mats,
                "animations": {}, "studies": {study_name: study}, "version": None, "brief": None,
                "notes": [{**r, "uses": []} for r in st["notes"] if r["name"] == of], "main": {"note": of, "named": True}}

    def share_rev(request, p, *_):
        return {"rev": p.rev}

    SHOWN = ("note", "built", "state", "measure", "parts", "motion", "lights", "pixels", "material", "took")

    def share_note(request, p, study_name, study, of, who, owner):
        parsed = notes.parse(p.read(of))
        report = p.report(of)
        return {"note": of, "is_note": True, "doc": "", "params": {}, "tags": {}, "joints": parsed["joints"], "ground": parsed["ground"], "placed": {},
                "report": {k: report[k] for k in SHOWN if k in report}, "snaps": {}, "tag_faces": {}, "tag_hits": {}, "checks": [], "versions": [],
                "load_check": {"status": "new", "changes": []}}

    def share_model(request, p, study_name, study, of, *_):
        return FileResponse(p.model(of, "draft", last=request.query_params.get("last") == "1"), media_type="model/gltf-binary", headers=NO_STORE)

    def share_faces(request, p, study_name, study, of, *_):
        if request.query_params.get("last") != "1":
            p.result(of)
        f = p.out / of / "faces.json"
        if not f.exists():
            raise Problem(f"{of} is not built yet", 404)
        return FileResponse(f, media_type="application/json", headers=NO_STORE)

    async def github_start(request: Request):
        if not github.configured():
            return HTMLResponse(share_signin("", False), 503)
        callback = f"{base_url(request.headers, request.url.scheme)}/auth/github/back"
        there, nonce = github.start(secret, request.query_params.get("next", "/"), callback)
        return RedirectResponse(there, 302, headers={"Set-Cookie": github.state_cookie(nonce, secure(request))})

    async def github_back(request: Request):
        if not github.configured():
            return HTMLResponse(share_signin("", False), 503)
        callback = f"{base_url(request.headers, request.url.scheme)}/auth/github/back"
        try:
            who, there = await run_in_threadpool(lambda: github.back(secret, request.query_params.get("code"), request.query_params.get("state"),
                                                                        request.cookies.get(github.STATE_COOKIE), callback))
        except (ValueError, OSError, httpx.HTTPError) as e:
            return HTMLResponse(share_signin("", True, str(e)), 400, headers=NO_STORE)
        response = RedirectResponse(there, 302)
        response.headers.append("Set-Cookie", github.cookie(secret, who, secure(request)))
        response.headers.append("Set-Cookie", f"{github.STATE_COOKIE}=; Path=/auth/github; Max-Age=0; HttpOnly; SameSite=Lax")
        return response

    async def github_out(request: Request):
        return RedirectResponse(github.safe_next(request.query_params.get("next")), 302,
                                headers={"Set-Cookie": f"{github.COOKIE}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax"})

    def get_note(request, ws, _body):
        p, name = note_of(request, ws)
        source = p.read(name)
        parsed = notes.parse(source)
        out = {"note": name, "source": source, "sha": workspace.sha(source), "doc": parsed["doc"], "params": parsed["params"], "tags": parsed["tags"],
               "joints": parsed["joints"], "ground": parsed["ground"], "placed": parsed["placed"],
               "is_note": parsed["is_note"]}
        if parsed["is_note"]:
            out["report"] = p.report(name)
            r = p.cached(name) or {}
            out["params"] = r.get("params") or parsed["params"]     # as the build saw them: a Note may share a module's
            out["snaps"] = r.get("snaps") or {}      # of its last build, also while it waits for the agent
            out["tag_faces"] = {k: t.get("faces", []) for k, t in (r.get("tags") or {}).items()}
            out["tag_hits"] = {k: {kind: t.get(kind, []) for kind in ("faces", "edges", "points", "parts", "curves")} for k, t in (r.get("tags") or {}).items()}
            out["checks"] = p.checks(name)
            out["versions"] = p.versions(name)
            out["load_check"] = p.load_check(name) if p.saved(name) else {"status": "new", "changes": []}
        return out

    def model(request, ws, _body):
        """?last=1: the draft's last build, even one the agent has not made again since the source changed."""
        p, name = note_of(request, ws)
        last = request.query_params.get("last") == "1"
        return FileResponse(p.model(name, request.query_params.get("v", "draft"), last=last), media_type="model/gltf-binary", headers=NO_STORE)

    def faces(request, ws, _body):
        p, name = note_of(request, ws)
        if request.query_params.get("last") != "1":
            p.result(name)
        f = p.out / name / "faces.json"
        if not f.exists():
            raise Problem(f"{name} does not build", 404)
        return FileResponse(f, media_type="application/json", headers=NO_STORE)

    def fingerprint(request, ws, _body):
        """What a saved version stores next to the Note: for the user's own git folder."""
        p, name = note_of(request, ws)
        v = request.query_params.get("v")
        saved = p.saved(name, int(v) if v else None)
        if not saved:
            raise Problem(f"{name} has not been saved" + (f" in version {v}" if v else ""), 404)
        return saved

    def picture(request, ws, _body):
        p, name = note_of(request, ws)
        q = request.query_params
        png = agent.picture(p, name, q.get("views", "iso,top,front,right"), q.get("v", "draft"), q.get("tags", "1") not in ("0", "false"), q.get("pose") or None)
        return Response(png, media_type="image/png", headers=NO_STORE)

    def put_tag(request, ws, body):
        """The person clicked a face and named it: the tag goes into the Note."""
        p, name = note_of(request, ws)
        tag = str(body.get("name", "")).strip()
        if not re.match(r"^[a-z][a-z0-9_]{0,39}$", tag):
            raise Problem("a tag name is lowercase letters, digits and underscores")
        try:
            if body.get("plane"):       # a plane put on a face, to draw on
                selector = {"kind": "plane", **tagging.clean_plane(body["plane"])}
                if body.get("face"):
                    selector["on"] = tagging.propose(body["face"])
            elif body.get("sketch"):    # a drawing made on a plane: the plane, the curves, and the face it lies on
                selector = {"kind": "sketch", **tagging.clean_sketch(body["sketch"])}
                if "on" not in selector and body.get("face"):
                    selector["on"] = tagging.propose(body["face"])
            elif body.get("items"):     # whatever is selected: one thing, or several as a group
                selector = tagging.propose_many(body["items"])
            elif body.get("face"):
                selector = tagging.propose(body["face"])
            else:
                selector = dict(body.get("selector") or {})
        except (KeyError, TypeError, ValueError) as e:
            raise Problem(f"that cannot be made a tag: {e}")
        if not selector.get("kind"):
            raise Problem("select something first")
        if body.get("role"):
            selector["role"] = str(body["role"]).strip()[:200]
        current = notes.parse(p.read(name))["tags"]
        return p.set_tags(name, {**current, tag: selector})

    def move_plane(request, ws, body):
        """A plane's distance off its face, changed afterwards. What was drawn on the plane goes with it."""
        p, name = note_of(request, ws)
        which = request.path_params["plane"]
        current = notes.parse(p.read(name))["tags"]
        plane = current.get(which)
        if not plane or plane.get("kind") != "plane":
            raise Problem(f"no plane {which!r} on {name}", 404)
        offset = body.get("offset")
        if not isinstance(offset, (int, float)) or isinstance(offset, bool) or abs(offset) > 1e5:
            raise Problem("the offset is a number of millimetres")
        by = float(offset) - float(plane.get("offset") or 0)
        plane["plane"] = {**plane["plane"], "origin": [round(o + by * n, 3) for o, n in zip(plane["plane"]["origin"], plane["plane"]["normal"])]}
        plane["offset"] = round(float(offset), 3)
        for tag in current.values():
            if tag.get("kind") == "sketch" and tag.get("plane_name") == which:
                tag["plane"] = dict(plane["plane"])
        return p.set_tags(name, current)

    def delete_tag(request, ws, _body):
        p, name = note_of(request, ws)
        current = notes.parse(p.read(name))["tags"]
        current.pop(request.path_params["tag"], None)
        return p.set_tags(name, current)

    def put_joint(request, ws, body):
        """A joint made or changed in Motion: it goes into the Note's JOINTS, in place of one of that name."""
        p, name = note_of(request, ws)
        which = request.path_params["joint"]
        if not re.match(r"^[A-Za-z][A-Za-z0-9_]{0,39}$", which):
            raise Problem("a joint's name is letters, digits and underscores")
        source = p.read(name)
        parsed = notes.parse(source)
        current = dict(parsed["joints"] or {})
        if request.method == "DELETE":
            current.pop(which, None)
            return p.set_joints(name, current)
        if body.get("face"):        # the axis picked in the view: the face is tagged (or its tag used), the joint turns about it
            try:
                selector = tagging.propose(body["face"])
            except (KeyError, TypeError, ValueError) as e:
                raise Problem(f"that face cannot be an axis: {e}")
            if selector["kind"] not in ("round_hole", "boss", "planar_face"):
                raise Problem("an axis is a round hole, a boss or a flat face")
            tags = dict(parsed["tags"] or {})
            same = next((k for k, t in tags.items() if {x: y for x, y in t.items() if x != "role"} == selector), None)
            if same is None:
                same = f"{which}_axis"
                tags[same] = {**selector, "role": f"the axis of the joint {which}"}
                source = notes.set_tags(source, tags)
            body = {**body, "axis": same}
        try:
            current[which] = joint_rules.clean(body)
        except ValueError as e:
            raise Problem(f"that is not a joint: {e}")
        with p.lock:      # ?answer=saved: the canvas, which loads the Note again (the sweeps are worked out then)
            return p.write(name, notes.set_joints(source, current), report=request.query_params.get("answer") != "saved")

    def checking(request, ws, _body):
        """How far a Note's joints are being worked out again: the canvas's bar while it waits for the Note."""
        p, name = note_of(request, ws)
        return p.checking(name)

    def put_animation(request, ws, body):
        """The keyframes of the timeline in Motion: kept in the project, nothing built from them."""
        p, name = note_of(request, ws)
        return {"animations": p.set_animation(name, body.get("animation"))}

    def put_study(request, ws, body):
        """A motion study (PUT {study}) or (DELETE) none: its timeline, camera, section and parts shown and see-through,
        kept in the project; nothing built from it."""
        p = ws.project(request.path_params["project"])
        return {"studies": p.set_study(request.path_params["study"], None if request.method == "DELETE" else body.get("study"))}

    def put_placed(request, ws, body):
        """An instance of another Note put at one of this Note's snap points (PUT {note, at, turn}), or taken away
        (DELETE): written into its PLACED, which build() reads, so the agent builds it again."""
        p, name = note_of(request, ws)
        which = request.path_params["instance"]
        if not notes.PLACE_NAME.match(which):
            raise Problem("an instance's name is lowercase letters, digits and _, starting with a letter")
        source = p.read(name)
        current = dict(notes.parse(source)["placed"] or {})
        if request.method == "DELETE":
            if which not in current:
                raise Problem(f"nothing is placed as {which!r} in {name}", 404)
            current.pop(which)
        else:
            try:
                spec = notes.clean_placed(body)
            except ValueError as e:
                raise Problem(str(e))
            if spec["note"] == name or spec["note"] not in p.note_names():
                raise Problem(f"{spec['note']!r} is not another Note of {p.name}: there are {', '.join(n for n in p.note_names() if n != name)}")
            snaps = (p.cached(name) or {}).get("snaps") or {}
            if spec["at"] not in snaps:
                raise Problem(f"{name} has no snap point {spec['at']!r}" + ("" if snaps else ": it has none (SNAPS) in its last build"))
            current[which] = spec
        with p.lock:
            return p.write(name, notes.set_placed(source, current))

    def put_ground(request, ws, body):
        """What stays put: a part or a rigid group, or several."""
        p, name = note_of(request, ws)
        ground = body.get("ground")
        if not (isinstance(ground, str) and ground) and not (isinstance(ground, list) and all(isinstance(g, str) and g for g in ground)):
            raise Problem("ground is a body's name, or a list of them")
        return p.set_joints(name, notes.parse(p.read(name))["joints"] or {}, ground)

    def pose(request, ws, body):
        """What the parts hit with the joints at these values; free parts where the page has dragged them."""
        p, name = note_of(request, ws)
        try:
            given = {str(k): float(v) for k, v in (body.get("values") or {}).items()}
            free = {str(k): [[float(x) for x in row] for row in m] for k, m in (body.get("free") or {}).items()}
        except (TypeError, ValueError, AttributeError):
            raise Problem("values is {joint: number}; free is {body: 4x4 rows}")
        return p.pose(name, given, free)

    def add_check(request, ws, body):
        p, name = note_of(request, ws)
        return {"added": p.add_check(name, body, by="user"), "report": p.report(name)}

    def put_check(request, ws, body):
        p, name = note_of(request, ws)
        p.put_check(name, request.path_params["check"], None if request.method == "DELETE" else body)
        return {"report": p.report(name)}

    def acknowledge(request, ws, _body):
        p, name = note_of(request, ws)
        return p.acknowledge(name)

    def save(request, ws, body):
        out = ws.project(request.path_params["project"]).save(str(body.get("message", "")), str(body.get("commit", "")))
        if out.get("saved") and not out.get("unchanged"):
            store.log(type="save", user=request.state.owner["username"], project=request.path_params["project"], version=out["version"], by="person")
        return out

    def diff(request, ws, _body):
        p, name = note_of(request, ws)
        q = request.query_params
        return p.diff(name, q.get("a", "1"), q.get("b", "draft"), float(q["tol"]) if q.get("tol") else None)

    def diff_model(request, ws, _body):
        p, name = note_of(request, ws)
        q = request.query_params
        path = p.diff_model(name, q.get("a", "1"), q.get("b", "draft"), q.get("side", "b"), float(q["tol"]) if q.get("tol") else None)
        return FileResponse(path, media_type="model/gltf-binary", headers=NO_STORE)

    def export(request, ws, _body):
        p, name = note_of(request, ws)
        fmt = request.path_params["fmt"]
        v = request.query_params.get("v", "draft")
        path = p.export(name, fmt, v)
        label = name if v == "draft" else f"{name}-v{v}"
        return FileResponse(path, media_type=EXPORTS[fmt], filename=f"{label}.{fmt}", headers=NO_STORE)

    def bom_of(request, ws, _body):
        p, name = note_of(request, ws)
        return p.bom(name)

    def bom_csv(request, ws, _body):
        p, name = note_of(request, ws)
        from . import bom as boms
        return Response(boms.as_csv(p.bom(name)), media_type="text/csv; charset=utf-8",
                        headers={**NO_STORE, "Content-Disposition": f'attachment; filename="{name}-bom.csv"'})

    def select(request, ws, body):
        p = ws.project(request.path_params["project"])
        agent.remember_selection(ws.id, p.name, body if body.get("items") or body.get("face") else None)
        return {"ok": True}

    # ---- the agent's door, as plain HTTP ------------------------------------------
    def agent_call(request, ws, body):
        """Any tool, by POST with a JSON object of its arguments."""
        name = request.path_params["tool"]
        fn = agent.TOOLS.get(name)
        args = dict(body)
        if fn:
            args = {k: coerce(v, inspect.signature(fn).parameters[k].annotation) if k in inspect.signature(fn).parameters else v
                    for k, v in args.items()}
        owner = request.state.owner
        result, png = agent.call(name, caller(ws, owner, request.headers, request.url.scheme), args)
        if png and "image/png" in request.headers.get("accept", ""):
            return Response(png, media_type="image/png", headers=NO_STORE)
        return result

    def upload_build(request, ws, body):
        """What the agent built of a Note on its own computer (monet/build.py), as a zip: taken by name, and only if
        it is a build of the files here. ?version=N: of a saved version, for its load check."""
        if "_zip" not in body:
            raise Problem("send the build as a zip (Content-Type: application/zip): result.json, faces.json, model.glb …")
        v = request.query_params.get("version")
        if v is not None and not v.isdigit():
            raise Problem("version is the number of a saved version")
        c = caller(ws, request.state.owner, request.headers, request.url.scheme)
        return agent.upload(c, request.path_params["project"], request.path_params["note"], body["_zip"], int(v) if v else None)

    def agent_tools(request, _ws, _body):
        owner = request.state.owner
        return {"workspace": owner["username"], "api": f"{base_url(request.headers, request.url.scheme)}/w/{owner['key']}/agent", "tools": tool_docs()}

    async def api_docs(request: Request):
        return Response(docs(base_url(request.headers, request.url.scheme)), media_type="text/markdown; charset=utf-8", headers=NO_STORE)

    n, f = "/w/{wid}/api/p/{project}/n/{note}", "/w/{wid}/file/p/{project}/n/{note}"
    routes = [
        Route("/", home),
        Route("/login", login_page),
        Route("/users", users_page),
        Route("/healthz", lambda _r: JSONResponse({"ok": True})),
        Route("/api/version", get_version),
        Route("/api", api_docs),
        Route("/llms.txt", api_docs),
        Route("/skill.zip", skill_zip),
        Route("/start.py", start_script),
        # logging in
        Route("/api/login", do_login, methods=["POST"]),
        Route("/api/login/card/{card}", card_info),
        Route("/api/logout", do_logout, methods=["POST"]),
        Route("/api/me", whoami),
        Route("/api/me/password", change_password, methods=["PUT"]),
        # the users, for admins
        Route("/api/users", admins(list_users)),
        Route("/api/users", admins(add_user), methods=["POST"]),
        Route("/api/users/{id}", admins(edit_user), methods=["PUT"]),
        Route("/api/users/{id}", admins(delete_user), methods=["DELETE"]),
        Route("/api/users/{id}/reset", admins(reset_user), methods=["POST"]),
        Route("/api/users/{id}/card", admins(recard_user), methods=["POST"]),
        Route("/api/users/{id}/key", admins(rekey_user), methods=["POST"]),
        Route("/api/users/{id}/card.svg", admins(card_svg)),
        # the person's door: /w/<username>, behind the login
        Route("/w/{wid}", canvas),
        Route("/w/{wid}/api/state", api(state)),
        Route("/w/{wid}/api/key", api(new_key), methods=["POST"]),
        WebSocketRoute("/w/{wid}/api/remote/tab", remote_tab),
        Route("/w/{wid}/api/projects", api(list_projects)),
        Route("/w/{wid}/api/projects", api(new_project), methods=["POST"]),
        Route("/w/{wid}/api/projects/upload", api(upload_project), methods=["POST"]),
        Route("/w/{wid}/api/p/{project}", api(project)),
        Route("/w/{wid}/api/p/{project}", api(delete_project), methods=["DELETE"]),
        Route("/w/{wid}/api/p/{project}/archive.zip", api(archive)),
        Route("/w/{wid}/api/p/{project}/project-of", api(project_of), methods=["POST"]),
        Route("/w/{wid}/api/p/{project}/rev", api(rev)),
        Route("/w/{wid}/api/p/{project}/checks", api(all_checks)),
        Route("/w/{wid}/api/p/{project}/brief", api(get_brief)),
        Route("/w/{wid}/api/p/{project}/brief", api(put_brief), methods=["PUT"]),
        Route("/w/{wid}/api/p/{project}/docs", api(list_docs)),
        Route("/w/{wid}/api/p/{project}/doc/{path:path}", api(get_doc)),
        Route("/w/{wid}/api/p/{project}/doc/{path:path}", api(put_doc), methods=["PUT", "DELETE"]),
        Route("/w/{wid}/api/manual", api(manual_list)),
        Route("/w/{wid}/api/manual/{path:path}", api(manual_file)),
        Route("/w/{wid}/api/p/{project}/looks", api(looks), methods=["PUT"]),
        Route("/w/{wid}/api/p/{project}/profile", api(put_profile), methods=["PUT"]),
        Route("/w/{wid}/api/p/{project}/save", api(save), methods=["POST"]),
        Route("/w/{wid}/api/p/{project}/selection", api(select), methods=["POST"]),
        Route(n, api(get_note)),
        Route(n + "/model.glb", api(model)),
        Route(n + "/faces.json", api(faces)),
        Route(n + "/render.png", api(picture)),
        Route(n + "/fingerprint.json", api(fingerprint)),
        Route(n + "/tags", api(put_tag), methods=["POST"]),
        Route(n + "/tags/{tag}", api(delete_tag), methods=["DELETE"]),
        Route(n + "/planes/{plane}", api(move_plane), methods=["PUT"]),
        Route(n + "/joints/{joint}", api(put_joint), methods=["PUT", "DELETE"]),
        Route(n + "/checking", api(checking)),
        Route(n + "/source", api(put_source), methods=["PUT"]),
        Route(n + "/electronics", api(get_electronics)),
        Route(n + "/electronics", api(put_electronics), methods=["PUT"]),
        Route(n + "/electronics/sync", api(sync_electronics), methods=["POST"]),
        Route("/w/{wid}/api/p/{project}/electronics", api(new_electronics), methods=["POST"]),
        Route(n + "/ground", api(put_ground), methods=["PUT"]),
        Route(n + "/placed/{instance}", api(put_placed), methods=["PUT", "DELETE"]),
        Route(n + "/animation", api(put_animation), methods=["PUT"]),
        Route("/w/{wid}/api/p/{project}/studies/{study}", api(put_study), methods=["PUT", "DELETE"]),
        Route("/w/{wid}/api/p/{project}/studies/{study}/share", api(share_study), methods=["GET", "POST", "DELETE"]),
        Route("/w/{wid}/api/p/{project}/repository", api(put_repository), methods=["PUT"]),
        Route("/w/{wid}/api/p/{project}/let-go", api(put_let_go), methods=["PUT"]),
        Route(n + "/pose", api(pose), methods=["POST"]),
        Route(n + "/checks", api(add_check), methods=["POST"]),
        Route(n + "/checks/{check}", api(put_check), methods=["PUT", "DELETE"]),
        Route(n + "/ack", api(acknowledge), methods=["POST"]),
        Route(n + "/diff", api(diff)),
        Route(n + "/diff.glb", api(diff_model)),
        Route(n + "/export.{fmt}", api(export)),
        Route(n + "/bom", api(bom_of)),
        Route(n + "/bom.csv", api(bom_csv)),
        # the agent's door: /w/<agent key>: the tools, and the files their answers point at
        # the share door: one study, watched (shared()); and signing in with GitHub for it
        Route("/auth/github", github_start),
        Route("/auth/github/back", github_back),
        Route("/auth/github/out", github_out),
        Route("/s/{token}", shared(share_page, page_too=True)),
        Route("/s/{token}/api/state", shared(share_state)),
        Route("/s/{token}/api/p/{project}", shared(share_project)),
        Route("/s/{token}/api/p/{project}/rev", shared(share_rev)),
        Route("/s/{token}/api/p/{project}/n/{note}", shared(share_note)),
        Route("/s/{token}/api/p/{project}/n/{note}/model.glb", shared(share_model)),
        Route("/s/{token}/api/p/{project}/n/{note}/faces.json", shared(share_faces)),
        Route("/w/{wid}/agent", door(agent_tools)),
        Route("/w/{wid}/agent/{tool}", door(agent_call), methods=["POST"]),
        Route("/w/{wid}/upload/{project}/{note}", door(upload_build), methods=["POST"]),
        Route(f + "/render.png", door(picture)),
        Route(f + "/model.glb", door(model)),
        Route(f + "/fingerprint.json", door(fingerprint)),
        Route(f + "/export.{fmt}", door(export)),
        Route(f + "/bom.csv", door(bom_csv)),
        Route("/w/{wid}/file/view.png", door(view_png)),
        Mount("/static/{build}", Fresh(directory=CANVAS)),      # /static/<commit>/canvas.js: what the pages ask for
        Mount("/static", Fresh(directory=CANVAS)),
    ]

    # any origin may call: what opens a workspace is the id in the address, not a cookie a foreign page could ride on
    site = Starlette(routes=routes,
                     middleware=[Middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])])
    site.state.workspaces, site.state.store, site.state.admin, site.state.remote = workspaces, store, admin, remote

    return site
