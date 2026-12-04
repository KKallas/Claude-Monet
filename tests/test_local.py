"""Monet local (skill/monet/scripts/local.py): the working copy brought together with the server's files, and the
terminal it gives the canvas: to a page of the linked Monet with this computer's token, and to nobody else."""
import asyncio
import importlib.util
import json

import pytest
import websockets

from monet.app import ROOT

spec = importlib.util.spec_from_file_location("monet_local", ROOT / "skill/monet/scripts/local.py")
local = importlib.util.module_from_spec(spec)
spec.loader.exec_module(local)

NOTE = '"""A block."""\nPARAMS = dict(a=1)\n\ndef build(p=PARAMS):\n    return None\n'


class Server:
    """The script's side of a server, as Monet local uses it: the files it has, what was sent, what was built."""
    URL = "https://monet.example/w/KEY"

    def __init__(self, files=None, off=False, brief="", kept=None, there=True, docs=None, old=False):
        self.files, self.sent, self.builds, self.off, self.brief = dict(files or {}), [], 0, off, brief
        self.docs, self.old = dict(docs or {}), old      # the other Markdown; a server from before there were docs
        self.kept, self.asked, self.there = dict(kept or {}), [], there      # checks and settings; what keep was asked; is there a project

    def _host(self):
        return "monet.example"

    def call(self, tool, **a):
        if self.off:
            raise SystemExit("monet: remote control is off")
        if not self.there and tool != "new_project":
            raise SystemExit(f"monet: no project {a.get('project')!r}; there are: none yet")
        if tool == "new_project":
            self.there = True
            return {"project": a["name"]}
        if tool == "kept":
            return {"files": dict(self.kept)}
        if tool == "keep":      # as the server does: a check it lacks is added, one it has is never changed or removed
            self.asked.append(sorted(a["files"]))
            added, left = {}, {}
            for name, text in a["files"].items():
                want, have = json.loads(text), json.loads(self.kept.get(name, '{"checks": []}'))
                if name == "monet.json":
                    self.kept[name] = text
                    continue
                ids = {c["id"]: c for c in have["checks"]}
                for c in want["checks"]:
                    if c["id"] not in ids:
                        have["checks"].append({**c, "by": "agent"})
                        added.setdefault(name[:-12], []).append(c["id"])
                    elif {k: v for k, v in c.items() if k != "by"} != {k: v for k, v in ids[c["id"]].items() if k != "by"}:
                        left.setdefault(name, []).append(f"{c['id']}: another check here by that name; only the person changes a check, in the canvas")
                left.setdefault(name, []).extend(f"{i}: here and not in the folder; only the person removes a check, in the canvas"
                                                 for i in ids if i not in {c["id"] for c in want["checks"]})
                self.kept[name] = json.dumps(have)
            return {"added": added, "set": [], "left": {k: v for k, v in left.items() if v}}
        if tool == "sources":
            return {"files": {f"{n}.py": t for n, t in self.files.items()}}
        if tool == "write_note":
            self.files[a["note"]] = a["source"]
            self.sent.append(a["note"])
            return {"note": a["note"]}
        if tool == "docs":
            if self.old:
                raise SystemExit("monet: no tool 'docs'; there are: brief, write_brief")
            return {"docs": ([{"path": "PROJECT.md", "text": self.brief}] if self.brief else []) + [{"path": k, "text": v} for k, v in self.docs.items()]}
        if tool == "write_doc":
            if a["path"] == "PROJECT.md":
                self.brief = a["text"]
            elif a["text"].strip():
                self.docs[a["path"]] = a["text"]
            else:
                self.docs.pop(a["path"], None)
            self.sent.append(a["path"])
            return {"path": a["path"]}
        if tool == "brief":
            return {"project": a["project"], "text": self.brief}
        if tool == "write_brief":
            self.brief = a["text"]
            self.sent.append("PROJECT.md")
            return {"project": a["project"], "text": self.brief}
        raise AssertionError(tool)

    def build_all(self, project):
        self.builds += 1
        return {}


def sync(tmp_path, server, prefer=""):
    return local.Sync(server, "p", tmp_path, prefer)


def test_a_note_written_here_is_sent_and_one_made_there_is_taken(tmp_path):
    server = Server({"theirs": NOTE})
    (tmp_path / "mine.py").write_text(NOTE)
    (tmp_path / "Not_A_Note.py").write_text("x = 1\n")
    s = sync(tmp_path, server)
    assert s.step()
    assert server.sent == ["mine"] and (tmp_path / "theirs.py").read_text() == NOTE
    assert server.builds == 1
    assert s.step() and server.sent == ["mine"] and server.builds == 1      # agreed: nothing more to do


def test_the_side_that_changed_since_they_agreed_wins_and_two_are_left_alone(tmp_path):
    server = Server({"a": NOTE, "b": NOTE, "c": NOTE})
    s = sync(tmp_path, server)
    s.step()
    (tmp_path / "a.py").write_text(NOTE + "# mine\n")                 # changed here
    server.files["b"] = NOTE + "# tagged in the canvas\n"             # changed there
    (tmp_path / "c.py").write_text(NOTE + "# mine\n")                 # changed on both sides
    server.files["c"] = NOTE + "# theirs\n"
    s.step()
    assert server.files["a"].endswith("# mine\n")
    assert (tmp_path / "b.py").read_text().endswith("# tagged in the canvas\n")
    assert (tmp_path / "c.py").read_text().endswith("# mine\n") and server.files["c"].endswith("# theirs\n")
    assert any("c.py was changed here and on the server" in line for line in local.LOG)
    # what they agreed on is remembered over a restart; --theirs settles what differs
    again = sync(tmp_path, server, "theirs")
    again.step()
    assert (tmp_path / "c.py").read_text().endswith("# theirs\n")


def test_a_note_deleted_here_is_not_taken_back_and_not_deleted_there(tmp_path):
    server = Server({"a": NOTE})
    s = sync(tmp_path, server)
    s.step()
    (tmp_path / "a.py").unlink()
    s.step()
    assert not (tmp_path / "a.py").exists() and "a" in server.files


def test_a_server_that_says_no_is_said_once_and_nothing_is_lost(tmp_path):
    server = Server(off=True)
    (tmp_path / "mine.py").write_text(NOTE)
    s = sync(tmp_path, server)
    assert not s.step() and not s.step()
    assert sum("remote control is off" in line for line in local.LOG) == 1
    server.off = False
    assert s.step() and server.sent == ["mine"]


@pytest.fixture
async def running(tmp_path, monkeypatch):
    monkeypatch.setattr(local, "runs", lambda told=None: {"shell": ["/bin/sh"], "codex": ["no-such-program-here"]})
    it = local.Local(Server(), "p", tmp_path, "the-token-of-this-computer", 0)
    async with websockets.serve(it.serve, "127.0.0.1", 0, origins=it.origins()) as server:
        yield it, f"ws://127.0.0.1:{server.sockets[0].getsockname()[1]}"
        for s in it.sessions.values():
            s.stop()


async def test_only_a_page_of_the_linked_monet_with_this_computers_token(running):
    it, url = running
    for origin in ("https://evil.example", "http://monet.example", None):
        with pytest.raises(websockets.InvalidStatus):
            async with websockets.connect(url, origin=origin):
                pass
    async with websockets.connect(url, origin="https://monet.example") as ws:
        await ws.send(json.dumps({"token": "guessed", "run": "shell"}))
        with pytest.raises(websockets.ConnectionClosed) as e:
            await ws.recv()
        assert e.value.rcvd.code == 4003
    assert not it.sessions


async def test_the_page_picks_a_name_from_the_list_never_a_command(running):
    it, url = running
    for name in ("rm -rf ~", "codex", "/bin/sh", ""):      # not on the list; on it but not installed; a path; nothing
        async with websockets.connect(url, origin="https://monet.example") as ws:
            await ws.send(json.dumps({"token": "the-token-of-this-computer", "run": name}))
            hello = json.loads(await ws.recv())
            assert hello["run"] is None and hello["runs"] == ["shell"]
    assert not it.sessions


async def read_until(ws, word: bytes, seconds: float = 10) -> bytes:
    got = b""
    async with asyncio.timeout(seconds):
        while word not in got:
            m = await ws.recv()
            if isinstance(m, bytes):
                got += m
    return got


async def test_a_terminal_in_the_folder_that_lives_on_when_the_page_goes(running, tmp_path):
    it, url = running
    hello = {"token": "the-token-of-this-computer", "run": "shell", "cols": 80, "rows": 24}
    async with websockets.connect(url, origin="https://monet.example") as ws:
        await ws.send(json.dumps(hello))
        first = json.loads(await ws.recv())
        assert first["run"] == "shell" and first["fresh"] and first["project"] == "p"
        await ws.send(b"echo $MONET_PROJECT-$((6*7)); basename \"$PWD\"; echo $MONET_URL\n")
        got = await read_until(ws, tmp_path.name.encode())
        assert b"p-42" in got and b"https://monet.example/w/KEY" in await read_until(ws, b"KEY") + got
    # the page went (a reload): the program runs on, and a page that comes back is shown what was written
    async with websockets.connect(url, origin="https://monet.example") as ws:
        await ws.send(json.dumps(hello))
        again = json.loads(await ws.recv())
        assert not again["fresh"] and again["running"] == ["shell"]
        assert b"p-42" in await read_until(ws, b"p-42")
        await ws.send(b"exit 3\n")
        async with asyncio.timeout(10):
            while True:
                m = await ws.recv()
                if isinstance(m, str) and json.loads(m).get("t") == "exit":
                    assert json.loads(m)["code"] == 3
                    break


async def test_a_file_given_in_the_panel_is_kept_in_the_folder_and_its_path_pasted(running, tmp_path):
    """Dropped, pasted or picked in the Terminal panel: kept in attachments/ under a name of its own, never over
    another and never outside it, and its path pasted where one types, as a terminal does with a dropped file."""
    import base64
    it, url = running
    picture = b"\x89PNG\r\n\x1a\n" + bytes(range(256)) * 40
    async with websockets.connect(url, origin="https://monet.example") as ws:
        await ws.send(json.dumps({"token": "the-token-of-this-computer", "run": "shell", "cols": 120, "rows": 24}))
        json.loads(await ws.recv())

        echoed = b""      # what the terminal said meanwhile: the pasted path may come back before "attached" does

        async def give(name, data):
            nonlocal echoed
            await ws.send(json.dumps({"t": "file", "name": name, "data": data}))
            async with asyncio.timeout(10):
                while True:
                    m = await ws.recv()
                    if isinstance(m, bytes):
                        echoed += m
                    elif json.loads(m).get("t") == "attached":
                        return json.loads(m)
        b64 = base64.b64encode(picture).decode()
        first = await give("My screen shot.png", b64)
        assert first == {"t": "attached", "path": "attachments/My-screen-shot.png", "bytes": len(picture)}
        assert (await give("My screen shot.png", b64))["path"] == "attachments/My-screen-shot-2.png"      # never over another
        assert (await give("../../../etc/passwd", base64.b64encode(b"x").decode()))["path"] == "attachments/passwd"
        assert "error" in await give("bad.pdf", "not base64!")
        if b"My-screen-shot.png" not in echoed:
            echoed += await read_until(ws, b"My-screen-shot.png")
        assert b"My-screen-shot.png" in echoed      # the path, pasted
    assert (tmp_path / "attachments" / "My-screen-shot.png").read_bytes() == picture
    assert sorted(f.name for f in (tmp_path / "attachments").iterdir()) == ["My-screen-shot-2.png", "My-screen-shot.png", "passwd"]
    assert not (tmp_path.parent / "etc").exists()


def test_the_tokens_it_answers_its_own_and_those_a_canvas_made(tmp_path, monkeypatch):
    monkeypatch.setattr(local, "CONFIG", tmp_path / "config")
    own = local.tokens()
    assert len(own) == 1 and local.tokens() == own                      # made once, kept
    assert local.tokens("a-token-the-canvas-made-0001") == [own[0], "a-token-the-canvas-made-0001"]
    for i in range(12):
        local.tokens(f"a-token-the-canvas-made-1{i:03d}")
    kept = local.tokens()
    assert kept[0] == own[0] and len(kept) == 9 and kept[-1].endswith("1011")      # the newest few
    assert oct((tmp_path / "config" / "local.json").stat().st_mode & 0o777) == "0o600"


async def test_a_page_with_a_token_the_canvas_made_gets_in(tmp_path, monkeypatch):
    monkeypatch.setattr(local, "runs", lambda told=None: {"shell": ["/bin/sh"]})
    # nothing said before: the Activity tab would send it all, and this client, which hangs up without reading, would
    # wait ten seconds for its goodbye behind those lines (twice: that was 20 of this suite's seconds; a browser reads)
    monkeypatch.setattr(local, "LOG", [])
    it = local.Local(Server(), "p", tmp_path, ["this-computers-own", "the-one-in-the-line"], 0)
    async with websockets.serve(it.serve, "127.0.0.1", 0, origins=it.origins()) as server:
        url = f"ws://127.0.0.1:{server.sockets[0].getsockname()[1]}"
        for token in ("this-computers-own", "the-one-in-the-line"):
            async with websockets.connect(url, origin="https://monet.example") as ws:
                await ws.send(json.dumps({"token": token, "run": "log"}))
                assert json.loads(await ws.recv())["run"] == "log"


async def test_a_port_another_program_has_is_passed_over(tmp_path, monkeypatch):
    import socket
    with socket.socket() as taken, socket.socket() as free:
        taken.bind(("127.0.0.1", 0))
        taken.listen()
        free.bind(("127.0.0.1", 0))
        ports = (taken.getsockname()[1], free.getsockname()[1])
    with socket.socket() as taken:
        taken.bind(("127.0.0.1", ports[0]))
        taken.listen()
        monkeypatch.setattr(local, "PORTS", ports)
        it = local.Local(Server(off=True), "p", tmp_path, "t", 0, quiet=True)
        task = asyncio.create_task(it.run())
        async with asyncio.timeout(5):
            while it.port != ports[1]:
                await asyncio.sleep(0.05)
        task.cancel()


def test_the_brief_is_kept_in_step_like_a_note_and_builds_nothing(tmp_path):
    """PROJECT.md: the project in words, for whoever works on it next. Written here it is sent; written in the canvas
    (or by another agent, elsewhere) it is taken; changed on both sides it is left alone and said."""
    server = Server({"a": NOTE})
    s = sync(tmp_path, server)
    s.step()
    assert not (tmp_path / "PROJECT.md").exists() and any("no PROJECT.md yet" in line for line in local.LOG)
    builds = server.builds
    (tmp_path / "PROJECT.md").write_text("# p\n\nA lamp.\n")
    assert s.changed()                                              # seen at the next look, as a Note is
    s.step()
    assert server.brief == "# p\n\nA lamp.\n" and server.sent == ["PROJECT.md"] and server.builds == builds
    server.brief = "# p\n\nA lamp.\n\n## Log\n\n- the person, in the canvas\n"
    s.step()
    assert (tmp_path / "PROJECT.md").read_text().endswith("- the person, in the canvas\n")
    (tmp_path / "PROJECT.md").write_text("# p\n\nmine\n")
    server.brief = "# p\n\ntheirs\n"
    s.step()
    assert (tmp_path / "PROJECT.md").read_text() == "# p\n\nmine\n" and server.brief == "# p\n\ntheirs\n"
    assert any("PROJECT.md was changed here and on the server" in line for line in local.LOG)
    sync(tmp_path, server, "mine").step()                            # --mine settles it
    assert server.brief == "# p\n\nmine\n"
    # one that is on the server comes into a fresh folder, with the Notes
    other = tmp_path / "elsewhere"
    other.mkdir()
    sync(other, server).step()
    assert (other / "PROJECT.md").read_text() == "# p\n\nmine\n" and (other / "a.py").exists()


def test_every_doc_is_kept_in_step_as_the_brief_is(tmp_path):
    """The project's other Markdown (its docs, its own skills) goes both ways as the brief does: made here it is sent,
    made in the canvas it is taken, into its folder; taken away in the canvas it goes here too; changed on both sides
    it is left alone. Nothing of it is built."""
    server = Server({"a": NOTE}, docs={"docs/wiring.md": "# Wiring\n"})
    s = sync(tmp_path, server)
    s.step()
    assert (tmp_path / "docs" / "wiring.md").read_text() == "# Wiring\n"
    builds = server.builds
    (tmp_path / ".claude" / "skills" / "print").mkdir(parents=True)
    (tmp_path / ".claude" / "skills" / "print" / "SKILL.md").write_text("# Print\n")
    (tmp_path / "attachments").mkdir()
    (tmp_path / "attachments" / "drawing.md").write_text("not a doc\n")      # what was given to the agent stays here
    (tmp_path / "node_modules").mkdir()
    (tmp_path / "node_modules" / "x.md").write_text("not a doc\n")
    assert s.changed()
    s.step()
    assert server.docs[".claude/skills/print/SKILL.md"] == "# Print\n" and server.builds == builds
    assert "attachments/drawing.md" not in server.docs and "node_modules/x.md" not in server.docs
    del server.docs["docs/wiring.md"]                                  # taken away in the canvas
    s.step()
    assert not (tmp_path / "docs" / "wiring.md").exists()
    (tmp_path / ".claude" / "skills" / "print" / "SKILL.md").write_text("# Print\n\nmine\n")
    server.docs[".claude/skills/print/SKILL.md"] = "# Print\n\ntheirs\n"
    s.step()
    assert server.docs[".claude/skills/print/SKILL.md"].endswith("theirs\n")
    assert (tmp_path / ".claude" / "skills" / "print" / "SKILL.md").read_text().endswith("mine\n")
    assert any(".claude/skills/print/SKILL.md was changed here and on the server" in line for line in local.LOG)


def test_a_server_from_before_docs_keeps_the_brief_alone(tmp_path):
    server = Server({"a": NOTE}, brief="# p\n", old=True)
    (tmp_path / "notes.md").write_text("# notes\n")
    sync(tmp_path, server).step()
    assert (tmp_path / "PROJECT.md").read_text() == "# p\n" and server.sent == []


def test_a_sitting_with_an_end_is_told_to_the_agent_and_said_before_it_is_over(tmp_path):
    import time

    async def go():
        one = local.Local(Server(), "p", tmp_path, "t" * 32, 0, until=time.time() + 300)
        assert one.env()["MONET_UNTIL"] == time.strftime("%Y-%m-%dT%H:%M", time.localtime(one.until))
        assert "MONET_UNTIL" not in local.Local(Server(), "p", tmp_path, "t" * 32, 0).env()      # no limit: nothing said
        before = len(local.LOG)
        one.clock()
        one.clock()
        assert [line for line in local.LOG[before:] if "minutes of this sitting are left" in line and "PROJECT.md" in line][1:] == []      # once
        assert any("5 minutes of this sitting" in line for line in local.LOG[before:])
        one.until = time.time() - 1
        one.clock()
        assert any("the time of this sitting is over" in line for line in local.LOG[before:])
    asyncio.run(go())


CHECKS = {"checks": [{"id": "size", "what": "size_x", "max": 40.0, "why": "fits the slot", "by": "user"}]}


def test_the_folder_holds_the_checks_and_settings_and_a_cloned_one_brings_them_in(tmp_path):
    """The folder is the whole project: what the person does to a check in the canvas is written into it, and a
    folder that came from a repository brings its checks to a server that has none. Added only: a check the server
    has is never changed or removed from a folder."""
    server = Server({"a": NOTE}, kept={"a.checks.json": json.dumps(CHECKS, indent=1) + "\n", "monet.json": '{"printer": "bambu_x1c", "material": "pla"}\n'})
    s = sync(tmp_path, server)
    s.step()
    assert json.loads((tmp_path / "a.checks.json").read_text()) == CHECKS and (tmp_path / "monet.json").exists()
    assert server.asked == []                                          # taken, nothing brought
    # the person changes a check in the canvas: it is in the folder at the next look, for git to see
    server.kept["a.checks.json"] = json.dumps({"checks": [{**CHECKS["checks"][0], "max": 42.0}]})
    s.step()
    assert json.loads((tmp_path / "a.checks.json").read_text())["checks"][0]["max"] == 42.0
    # written another way round (who added it, 42 for 42.0) it is the same file: nothing moves
    (tmp_path / "a.checks.json").write_text(json.dumps({"checks": [{"what": "size_x", "id": "size", "max": 42, "why": "fits the slot", "by": "agent"}]}))
    s.step()
    assert server.asked == []
    # the folder changes a check (somebody edited the file, or pulled it): not from here. Said once, asked once
    (tmp_path / "a.checks.json").write_text(json.dumps({"checks": [{**CHECKS["checks"][0], "max": 99.0}]}))
    s.step()
    s.step()
    assert server.asked == [["a.checks.json"]] and json.loads(server.kept["a.checks.json"])["checks"][0]["max"] == 42.0
    assert [line for line in local.LOG if "only the person changes a check" in line][1:] == []

    # the same folder on another computer, with another person's Monet that has no such project
    other = Server(there=False)
    clone = tmp_path / "clone"
    clone.mkdir()
    (clone / "a.py").write_text(NOTE)
    (clone / "a.checks.json").write_text(json.dumps(CHECKS))
    (clone / "PROJECT.md").write_text("# p\n\nFrom the repository.\n")
    c = sync(clone, other)
    assert c.step() and other.there and other.files == {"a": NOTE}       # made, and the Notes sent
    assert json.loads(other.kept["a.checks.json"])["checks"][0]["id"] == "size" and other.brief.startswith("# p")
    assert any("1 check of the folder's added on the server (size)" in line for line in local.LOG)
    c.step()
    assert other.asked == [["a.checks.json"]]                           # agreed: not asked again
    # an empty folder makes no project by a mistyped name
    nothing = tmp_path / "nothing"
    nothing.mkdir()
    gone = Server(there=False)
    assert not sync(nothing, gone).step() and not gone.there


def test_the_plans_usage_from_what_claude_code_knows(tmp_path, monkeypatch):
    spec = importlib.util.spec_from_file_location("monet_usage", ROOT / "skill/monet/scripts/usage.py")
    usage = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(usage)
    monkeypatch.setattr(usage, "KEPT", tmp_path / "cache" / "usage.json")
    monkeypatch.setenv("CLAUDE_CONFIG_DIR", str(tmp_path))
    now = 1_799_990_000      # 2027-01-15, 05:13 UTC
    # what Claude Code fetched for /usage: older, but the only one that knows a model's own week
    (tmp_path / ".claude.json").write_text(json.dumps({"oauthAccount": {"x": 1}, "cachedUsageUtilization": {"fetchedAtMs": (now - 3600) * 1000, "utilization": {"limits": [
        {"kind": "session", "percent": 15, "resets_at": "2027-01-15T08:00:00+00:00"},
        {"kind": "weekly_all", "percent": 9, "resets_at": "2027-01-17T08:00:00+00:00"},
        {"kind": "weekly_scoped", "percent": 30, "resets_at": "2027-01-17T08:00:00+00:00", "scope": {"model": {"display_name": "Fable"}}},
        {"kind": "weekly_scoped", "percent": 99, "resets_at": "2020-01-01T00:00:00+00:00", "scope": {"model": {"display_name": "Gone"}}}]}}}))
    assert [(k, b["pct"]) for k, b in usage.read(now).items()] == [("session", 15), ("week", 9), ("fable", 30)]      # a reset that passed is left out
    # the status line, after a reply: fresher, so it wins; the line Claude Code shows says all three
    line = usage.keep({"rate_limits": {"five_hour": {"used_percentage": 23.5, "resets_at": now + 600}, "seven_day": {"used_percentage": 41.2, "resets_at": now + 9000}}}, now)
    assert line == "Session 24% · Week 41% · Fable 30%"
    assert usage.read(now)["session"] == {"label": "Session", "pct": 23.5, "resets": now + 600, "at": now}
    assert usage.read(now + 601).get("session", {}).get("pct") == 15      # its window reset: what /usage knew is all there is
    # Claude Code is started with it as its status line, unless the person has their own
    monkeypatch.setattr(local.Path, "home", lambda: tmp_path)
    (tmp_path / ".claude").mkdir()
    assert local.status_line()[0] == "--settings" and "usage.py" in json.loads(local.status_line()[1])["statusLine"]["command"]
    (tmp_path / ".claude" / "settings.json").write_text(json.dumps({"statusLine": {"type": "command", "command": "mine"}}))
    assert local.status_line() == []


async def test_the_page_is_told_the_plans_usage_now_and_when_it_changes(running):
    it, url = running
    it.usage = {"week": {"label": "Week", "pct": 9.0, "resets": 1, "at": 1}}
    async with websockets.connect(url, origin="https://monet.example") as ws:
        await ws.send(json.dumps({"token": "the-token-of-this-computer", "run": "log"}))
        got = []
        async with asyncio.timeout(10):
            while len(got) < 2:
                m = await ws.recv()
                if isinstance(m, str) and json.loads(m).get("t") == "usage":
                    got.append(json.loads(m)["bars"])
                    if len(got) == 1:
                        for q in it.watchers:
                            q.put_nowait({"fable": {"label": "Fable", "pct": 30.0, "resets": 1, "at": 1}})
    assert got[0]["week"]["pct"] == 9.0 and got[1]["fable"]["pct"] == 30.0


def test_the_terminal_runs_as_the_person_with_their_own_path():
    import sys
    from pathlib import Path
    here = str(Path(sys.executable).parent)
    env = local.own_env({"PATH": f"{here}:/Users/k/.cache/uv/environments-v2/abc/bin:/opt/homebrew/bin:/usr/bin:/opt/homebrew/bin",
                         "VIRTUAL_ENV": "/Users/k/.cache/uv/environments-v2/abc", "HOME": "/Users/k", "GH_CONFIG_DIR": "/Users/k/.gh"})
    assert env["PATH"] == "/opt/homebrew/bin:/usr/bin" and "VIRTUAL_ENV" not in env      # theirs: gh and python3 as they have them
    assert env["HOME"] == "/Users/k" and env["GH_CONFIG_DIR"] == "/Users/k/.gh"
    it = local.Local(Server(), "p", Path("."), "t", 0)
    assert it.env()["MONET_PROJECT"] == "p" and here not in it.env()["PATH"].split(":")


# ---- whether the agent works, asks or is done (local.Agent; Adam Designer's docs/21 §3a, its tests ported) ----
def play(name: str, steps: list) -> list:
    """The titles, hooks and keys of real runs (Claude Code 2.1.332, Codex 0.137, 2026-11-30) played into an Agent on a
    clock of its own: steps are (seconds after the last, what, value); the state after each. A name ending in ! has had
    nothing written to it yet."""
    clock, timers = [100.0], []

    class Timer:
        def __init__(self, at, fn):
            self.at, self.fn, self.off = at, fn, False

        def cancel(self):
            self.off = True

    def later(d, fn):
        timers.append(Timer(clock[0] + d, fn))
        return timers[-1]
    a = local.Agent(name.strip("!"), lambda: None, later, lambda: clock[0])
    a.begin()
    if not name.endswith("!"):
        a.typed(b"hi")
    out = []
    for dt, what, v in steps:
        end = clock[0] + dt
        for t in sorted(timers, key=lambda t: t.at):
            if not t.off and t.at <= end:
                clock[0], t.off = t.at, True
                t.fn()
        clock[0] = end
        if what == "title":
            a.heard(f"\x1b]0;{v}\x07".encode())
        elif what == "raw":
            a.heard(v.encode())
        elif what == "key":
            a.typed(v.encode())
        elif what == "hook":
            a.word(v)
        out.append(a.state)
    return out


def test_claude_code_a_turn_a_permission_answered_done_a_key():
    assert play("claude", [
        (1, "title", "✳ Claude Code"), (5, "key", "hi\r"), (0.6, "title", "◐ Claude Code"), (0.1, "hook", "turn"), (0.9, "title", "◑ Claude Code"),
        (0.3, "title", "✳ Claude Code"), (0.1, "hook", "asks"), (6, "hook", "waits"), (1, "key", "\x1b[B"), (1, "key", "\r"),
        (0.1, "title", "◐ x"), (1, "hook", "stop"), (0.1, "title", "✳ x"), (1, "", ""), (60, "key", "\x1b[I"), (1, "key", "a"),
    ]) == ["ready", "ready", "works", "works", "works", "works", "asks", "asks", "asks", "asks", "works", "works", "works", "done", "done", "ready"]


def test_claude_code_a_background_agent_keeps_it_working_and_a_one_frame_end_is_not_done():
    assert play("claude", [(1, "title", "◐ x"), (1, "hook", "stop"), (0.4, "title", "◑ x"), (1, "title", "✳ x"), (0.01, "title", "◐ x"),
                           (0.4, "", ""), (0.5, "title", "✳ x"), (0.6, "", "")]) == ["works"] * 7 + ["done"]


def test_claude_code_stopped_with_esc_is_ready_who_stopped_it_knows():
    assert play("claude", [(1, "title", "◐ x"), (6, "key", "\x1b"), (0.1, "title", "✳ x"), (1, "", "")])[-1] == "ready"
    assert play("claude", [(1, "title", "◐ x"), (1, "title", "✳ x"), (0.1, "hook", "asks"), (5, "key", "\x1b"), (9, "", "")])[-2:] == ["ready", "ready"]


def test_claude_code_what_was_let_through_asked_nothing_what_stands_unanswered_does():
    assert play("claude", [(1, "title", "◐ x"), (0.1, "hook", "asks"), (0.9, "title", "◑ x"), (1, "title", "✳ x"), (0.1, "hook", "stop"),
                           (1, "", "")]) == ["works"] * 5 + ["done"]
    assert play("claude", [(1, "title", "◐ x"), (0.1, "hook", "asks"), (6, "hook", "waits"), (1, "title", "◑ x"), (1, "key", "\r")]) \
        == ["works", "works", "asks", "asks", "works"]


def test_claude_code_a_title_cut_in_two_and_one_that_says_nothing_known_leaves_it_to_the_hooks():
    assert play("claude", [(1, "raw", "text\x1b]0;◐ a lo"), (0.1, "raw", "ng one\x07more"), (1, "raw", "\x1b"), (0, "raw", "]0;✳ x\x1b\\"),
                           (1, "", "")]) == ["ready", "works", "works", "works", "done"]
    assert play("claude", [(1, "title", "claude"), (1, "hook", "turn"), (1, "hook", "asks"), (1, "key", "\r"), (9, "hook", "stop"),
                           (1, "", "")]) == ["ready", "works", "asks", "works", "works", "done"]


def test_codex_by_its_title_alone_and_starting_up_is_no_turn():
    assert play("codex", [(1, "title", "monet"), (1, "title", "⠏ monet"), (3, "title", "[ ! ] Action Required | monet"),
                          (1, "title", "[ . ] Action Required | monet"), (1, "key", "y"), (0.1, "title", "⠇ monet"), (3, "title", "monet"),
                          (1, "", ""), (1, "key", "h")]) == ["ready", "works", "asks", "asks", "asks", "works", "works", "done", "ready"]
    assert play("codex", [(1, "title", "⠏ monet"), (4, "key", "\x1b"), (0.1, "title", "monet"), (1, "", "")])[-1] == "ready"
    assert play("codex!", [(1, "key", "\r"), (1, "title", "⠏ monet"), (2, "title", "monet"), (1, "", ""), (1, "key", "hi"), (1, "title", "⠏ monet"),
                           (2, "title", "monet"), (1, "", "")]) == ["ready", "works", "works", "ready", "ready", "works", "works", "done"]


def test_claude_code_is_given_hooks_for_the_run_beside_the_persons_own(tmp_path, monkeypatch):
    monkeypatch.setattr(local.Path, "home", lambda: tmp_path)
    given = json.loads(local.settings(tmp_path / "run")[1])
    assert "usage.py" in given["statusLine"]["command"]
    assert set(given["hooks"]) == {"UserPromptSubmit", "PermissionRequest", "Notification", "Stop"}
    assert str(tmp_path / "run" / "events") in given["hooks"]["Stop"][0]["hooks"][0]["command"]
    (tmp_path / ".claude").mkdir()
    (tmp_path / ".claude" / "settings.json").write_text(json.dumps({"statusLine": {"type": "command", "command": "mine"}}))
    given = json.loads(local.settings(tmp_path / "run")[1])
    assert "statusLine" not in given and "Stop" in given["hooks"]      # their status line stays theirs; the hooks still say
    assert local.settings(None) == []


async def test_a_page_that_listens_is_told_how_the_agents_are_now_and_at_every_change(running, tmp_path):
    it, url = running
    it.told = tmp_path / "run"
    it.told.mkdir()
    async with websockets.connect(url, origin="https://monet.example") as ws:
        await ws.send(json.dumps({"token": "the-token-of-this-computer", "run": "watch"}))
        assert json.loads(await ws.recv())["run"] == "watch"
        assert json.loads(await ws.recv())["agents"]["claude"]["state"] == "off"
        it.agents["claude"].begin()
        assert json.loads(await ws.recv())["agents"]["claude"]["state"] == "ready"
        it.agents["claude"].typed(b"make the foot wider\r")      # the person asked it something
        (it.told / "events").write_text("turn\n")      # what a hook wrote
        it.look()
        assert json.loads(await ws.recv())["agents"]["claude"]["state"] == "works"
        it.look()      # read once
        (it.told / "stop.json").write_text(json.dumps({"background_tasks": [{"type": "shell", "status": "running"}]}))
        with (it.told / "events").open("a") as f:
            f.write("stop\n")
        it.look()
        async with asyncio.timeout(5):      # still for SETTLE, then done, with what it left running said
            while (said := json.loads(await ws.recv())["agents"]["claude"])["state"] != "done":
                pass
        assert said["behind"] == 1
    async with asyncio.timeout(5):      # the page went: it is told nothing more
        while it.ears:
            await asyncio.sleep(0.01)


def test_the_words_over_the_terminal():
    """canvas/agentstate.js: the band's words and what the Terminal button shows; in node."""
    import shutil
    import subprocess
    node = shutil.which("node")
    if not node:
        pytest.skip("no node on this machine")
    done = subprocess.run([node, "--test", str(ROOT / "tests/agentstate.test.mjs")], capture_output=True, text=True, timeout=120)
    assert done.returncode == 0, done.stdout[-2000:]
