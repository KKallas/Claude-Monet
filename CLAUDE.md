# CLAUDE.md: working on Monet

Read README.md first. It is the design. This file is how to work on it.

## Principles

- **The Note is the part.** One Python file per part: docstring = intent and rules,
  `PARAMS`, `TAGS`, `build()` returning a build123d solid. Generated files (3MF, STL,
  GLB) are outputs; don't hand-edit them.
- **No feature trees, no constraint solvers.** Re-derive geometry from intent.
- **Checks are owned by the user.** Never loosen, delete or skip a check to make it
  pass. If a check fails, fix the geometry or stop and report.
- **Verify, don't assume.** "It ran without errors" is not success. Success is: checks
  pass and, for an existing part, the load check (fingerprint + tags + diff) is green.
- **Punk engineering.** Prefer existing libraries (build123d, yet-another-cad-viewer,
  three.js, trimesh) over writing new ones. Small, readable modules.

## Conventions

- Python 3.11+, manage with `uv`; pin build123d and OCP versions in the lock file:
  geometry must not drift silently between machines.
- Units: millimetres everywhere. Z up.
- Tests: `pytest`. Each Note gets a test that builds it and runs its checks
  (`tests/test_notes.py` picks up every Note under `notes/`).
- Every saved version stores a GLB and a fingerprint JSON next to the Note.

## Reference: the MG400 work table

`reference/mg400_rakis/` is the first real project, built in Fusion 360:
- `build_rakis_F.py`: Fusion API script (runs only inside Fusion, via
  `exec(open(path).read())` in Text Commands). Read it for geometry and intent; do not
  try to run it here.
- `F_report.json`: what that script produced (body sizes, volumes, heights). Use as
  acceptance numbers when porting.
- `RAKIS_SYSTEM.md`: system description for students' holder design (coordinate
  frame, Gridfinity grid, cell table, cable space).

Porting notes:
- Fusion API units are centimetres; F_report values are already mm.
- The nest pocket comes from projecting the MG400 base outline from the robot model:
  190 x 190 mm, corner radius 10 mm (measured in Fusion).
- Fusion's taper sign was found by trial (keep the cut that removes less volume);
  in build123d use `extrude(..., taper=...)` and check the result the same way.
- Printer for this project: Bambu Lab X1C, bed 256 x 256 mm, PLA.

## Where things stand

The four first tasks are done (skeleton, the MG400 port, fingerprint + load check, canvas).
The README's "What is missing" is the list of what comes next. Things that are easy to get
wrong:

- **Accounts as in Adam Designer** (`monet/auth.py`, `monet/store.py`): an admin lets people
  in; a card link sets the first password; there is no signing up. Each user has one
  workspace, in a folder named by their user id (never by name or key).
- **Two doors.** The person: `/w/<username>/…`, behind the login (cookie, or HTTP Basic for
  scripts). Their agent: `/w/<agent key>/agent/<tool>` (POST JSON),
  `/w/<agent key>/upload/<project>/<note>` (a build, as a zip) and `/w/<agent key>/file/…` (GET),
  with the key as the only credential. There is no GET or parts workflow for fetch-only LLMs:
  agents need a shell (Kaspar, 2026-10-26). A route belongs to one
  door or the other (`api()` and `door()` in `monet/app.py`); do not make one answer to both.
- **No model in the server.** The agent is the user's own harness. One definition of the
  tools: `monet/agent.py`, over HTTPS; it is described for LLMs at `/api`. **MCP was taken out** (Kaspar, 2026-11-14),
  with the Connect dialog and the skill download that carried the link: an agent needs a shell to build, so the
  skill's script is the one way in. Do not bring a connector back without him.
- **The server never runs a Note** (Kaspar, 2026-10-26). The agent builds on the user's computer
  (`monet/build.py`, shipped in the skill zip with the server's own modules and its kernel pinned:
  `builder_script()` in `monet/app.py`) and uploads; `Project.accept_build` takes it only if every file
  it read matches (`note.dep_key`: the Note's own file by `geometry_key`, without its TAGS/JOINTS/GROUND/
  TIPS) and the libs equal `runner.versions()`. A canvas edit of those literals is worked out on the
  server from the stored build (`monet/derive.py`, with the mesh ray test of `monet/rays.py`, which the
  runner uses too). Never add a path that builds on the server; templates are prebuilt into the image
  (`monet/prebuild.py`). The load check compares an uploaded build of the saved version (`waiting`
  until there is one). Keep accounts and secrets out of `storage/`.
- **Snap points and instances** (Kaspar, 2026-10-27): a Note's `SNAPS` (computed; the runner records them in
  `result["snaps"]`, `derive.clean_snaps`) say where other Notes may go; `PLACED` (a plain literal the person
  rewrites through `PUT …/placed/<name>`) puts them there, and build() reads it, so placing makes the assembly stale
  until the agent builds (decided: not composed on the server). `derive.attached` holds each instance on the body
  its snap is `on`. The canvas draws the snaps in Assembly → Place and ghosts what is not built yet.
- **Git is the user's**, in a folder on their computer; the server keeps numbered versions.
  No git on the server.
- **The agent's door has no tool to change or remove a check, acknowledge a load check,
  delete a Note, or delete a project or bring one in from an archive** (an archive carries
  checks; making a project of a design is not that: its checks are this project's own, copied as they are). Those are routes of the canvas API only. Keep it that way. That is also why the agent
  runs **no code in the person's canvas** (Adam Designer's `page` was left out on purpose, Kaspar
  2026-10-25): code in a logged-in page is the person, and no route could tell it apart. The agent
  edits at file level through its tools; the page answers only `screen`, `goto` and `view`.
- **The agent key alone opens the agent's door; there is no remote control switch** (Kaspar, 2026-11-13: the
  agent runs on the person's computer, started by their own hand, so a switch and its 15 minutes were one step too
  many). A new key closes it (the person's, or an admin's for them); logging out does not. Do not bring a switch or a
  timer back without him. What is left in `monet/remote.py` and `canvas/remote.js` (from Adam Designer's docs/15,
  without its `page`) is the agent's line to the open canvas: only the person's own pages dial
  `/w/<username>/api/remote/tab`, never an admin's looking in, and they answer `screen`, `goto` and `view`.
- **Monet local and the terminal** (Kaspar, 2026-11-13; the plan is docs/REWIRE.md): `skill/monet/scripts/local.py`,
  started by `monet.py local <project> [folder]`, runs on the person's computer: it sends, builds and uploads the
  folder's Notes as they change, writes what the canvas changed into the folder, and leaves a file changed on both
  sides alone (no merge yet). `canvas/terminal.js` opens a websocket from the page **straight to 127.0.0.1**; decided:
  direct only, never relayed through the server. Monet local takes only the Origin of the Monet it is linked to and
  a token it knows, and starts only names from its own list (`runs()`): the page never sends a command line.
  **One line starts it** (Kaspar, 2026-11-13: anything more was too complicated): the Terminal panel shows
  `uv run <origin>/start.py <agent link> <project> --pair=<token>`; `/start.py` (public, no key in it:
  `skill/monet/scripts/start.py`) fetches `/skill.zip` into `~/.cache/monet`, keeps the link, and runs local.py in
  `~/monet/<project>`. The page makes the token (kept in its localStorage) and looks for Monet local by itself on
  the ports of `PORTS` (the same list in local.py and terminal.js; the first free one is taken). What Monet local
  says (`say()`) is the same in its own terminal and in the panel's Activity tab. It looks at the folder every
  second and at the server every few (`EVERY`), at once on a poke from the page. The agent link lives in
  `~/.config/monet/link` (`monet.py link`), never in a project's folder.
- **An uploaded archive is not trusted**: `Workspace.import_project` takes files by name
  against `ARCHIVED` and writes each under that name; it never extracts a zip to a path the
  zip gives. Keep it that way.
- **A Note is only ever executed in `monet/runner.py`**, in its own process, on the agent's computer
  (or for the templates, when the image is made). The server reads Notes with `ast` (`monet/note.py`),
  so `TAGS`, `JOINTS`, `GROUND` and `TIPS` must stay plain literals.
- **Joints are as-built** (`monet/joints.py`; the canvas's copy is `canvas/motion.js`, and a test
  holds the two together): 0 is where `build()` puts the parts, a joint only says how they may
  still move. No solver: a loop is `follows`, a linear sum of other joints. A clash is *new*
  overlap as a joint moves; what overlaps as built is the interference, reported apart. The
  server answers what a pose hits from the build's preview mesh (`Project.pose`), never by
  running the Note.
- **A joint changed in the canvas shows at once** (Kaspar, 2026-11-18: a range saved took 153 s on the droplet, and
  the slider held the old one): `changeJoint` in canvas.js shows the range and the lock before the server answers,
  PUTs with `?answer=saved` (the joint written, no report), then loads the Note with a bar of how far the server is
  (`GET …/checking`, `Project.checking`, fed by `joints.analyse(progress=…)`); refused, it is put back. Working the
  motion out again keeps each sweep whose joint is as it was (`joints.swept_key`, from the motion before), and the
  interference: only the changed joint is swept again.
- **Facts that are no shape** (Kaspar's lamp issues, 2026-11-10): `MATERIAL`, `MATERIALS`, `MASS`, `POSES`, `BOM`
  and `DRIVES` are plain literals (`note.FACTS`), left out of `geometry_key`, worked out by the server from the stored
  build when it reports (`Project.facts`: mass from `materials.py`, torque by virtual work in `joints.torque`, the BOM in
  `bom.py`; `POSES` in `derive`, as joints are). `KEEPOUT` and parts named `keepout_*` *are* geometry: the runner leaves
  them out of the fingerprint and exports, `joints.analyse` out of interference and sweeps. A Note's optional
  `pieces()` (usually `monet.split.split`) is what is printed: exports and `fits_bed`/`solids` follow it, the
  assembly still uses `build()`. The agent may write a timeline (`animate`): it changes no geometry.
- **The action line is data, never code** (Kaspar, 2026-11-11): the timeline's `actions` have two verbs, `pause` and
  `goto` (`workspace.ACTIONS`); add a verb when one is needed, never a script, since the agent runs no code in the canvas.
  Playing steps through `advance` in `canvas/timeline.js`, and the canvas's video through `played` there
  (`tests/advance.json`; the Python copy went with the server's video). The finish by picture models is planned in the README
  ("Showing it"); who calls the models is still open.
- **The video is the canvas's own** (`canvas/video.js`, `startFilm`/`shoot` in canvas.js): rendered in the background,
  frames between the view's pictures, from a frozen camera, poses by `placeParts`, levels by `lamps.lightly`, never
  `poseTo`/`setLevel`, which check clashes and restyle; it starts by itself when playing runs under 25 fps. **The server
  draws no video** (Kaspar, 2026-11-14): `render_animation`, `monet/jobs.py`, the animation routes and ffmpeg were
  taken out (they were most of the test suite's time). An agent sees a moment of a motion with `pose`. Do not render in
  a request, and do not bring a renderer back to the server without him.
- **Find** (Kaspar, 2026-11-14: "if I am looking for a certain check to manually change"): one box at the top of the
  panel beside the view (`canvas/find.js`, `/` goes there). The Notes' tree keeps the Notes whose name or *kept checks* match
  (`GET …/p/<project>/checks`, `Project.all_checks`, the person's door), and `sift()` narrows every list card of the
  panel after it is drawn (`putPanel` in `renderPanel`); `is:red`/`is:agent`/`is:waiting` read `data-is` and the status
  rows. The agent fills it with `goto(..., find=…)`: words, never code, so the page still answers only `screen`, `goto`
  and `view`. A check is changed with ✎ in the Checks card (PUT `…/checks/<id>`, the person's door only).
- **The view's own tools** (Kaspar, 2026-11-14): **Sel** and F zoom to what is selected (`zoomToSelection`: the
  selection's box where explode or a pose has put it; the scene's `radius` stays, so the clipping planes do), ⌖ on an
  object's row selects it and zooms. **Picture** (issue #11, `renderImage`) draws the view as it is, bigger than the
  screen, by raising the renderer's pixel ratio for one frame, with the selection and the measurement left out, and
  saves a PNG: in the browser, like the video; the server draws neither.
- **The agent in the Terminal panel is the person at their computer** (Kaspar, 2026-11-14: "the commandline should be
  via my user so gh would have the correct credentials"): Monet local starts it as them, with their PATH (`own_env`
  in local.py takes out what `uv run` put in front), Claude Code with `--chrome` (Claude in Chrome: their own browser),
  and `monet.py view [out.png]` saves the picture of their open canvas for it, the key never printed.
- **Motion studies** (Kaspar, 2026-11-18): monet.json `studies` (`Project.set_study`, `clean_study`): named per
  project, each a timeline of an assembly (`of`) that also keys the camera, the section's position (its axis and side
  are the study's), parts shown (held) and see-through (straight), and keeps a view (style, edges). The timeline holds
  them as lines `@camera`, `@section`, `^part`, `%part` beside joints and `~lights` (`kept`/`opened` in timeline.js);
  `viewNow`/`viewTo` in canvas.js read and put them, and the video applies them per frame. An assembly's old
  `animations[note]` is its own study (named after it), moved over on the first write; `set_animation` is a door to it.
- **Files given to the agent** (Kaspar, 2026-11-18): dropped on the Terminal panel, a picture pasted into it, or picked
  with Attach: sent on the 127.0.0.1 line (`{t: file}`), kept by Monet local in the folder's `attachments/` by a safe name
  of its own (`Local.attach`), and the path pasted into what runs as a bracketed paste, as a terminal does with a dropped
  file. Never through the server. The terminal's letters have a size of their own (A−/A+, kept in the browser).
- **Whether the agent works, asks or is done** (Kaspar, 2026-12-04: borrowed from Adam Designer's Step 21.6): a band over
  the terminal (WORKING blue and striped, NEEDS YOUR ANSWER amber and pulsing, DONE, YOUR TURN green, Ready), the panel's
  frame and the tabs' lamps in its colour, and the header's Terminal button, the panel open or not. Monet local reads it
  from what the programs say themselves (`Agent` in local.py): the terminal title's spinner (Claude Code ◐ ◑ / ✳, Codex
  braille / *Action Required*, asked for with `-c tui.terminal_title`) and, for Claude Code, hooks given for the run
  beside the person's own (`settings()`: one word a line to a run folder in `~/.cache/monet`). A key typed after *done*
  is *ready*; Esc is *ready* (who stopped it knows); nothing typed yet is starting up, never *done*. The page hears it on
  a line of its own that only listens (`run: watch`, `{t: agents}`), dialled once this browser has reached Monet local
  (`monet.term.met`); the words are `canvas/agentstate.js`. Tests: `tests/test_local.py` plays the titles and hooks of
  real runs (Claude Code 2.1.332, Codex 0.137) into `Agent`.
- **The plan's usage over the terminal** (Kaspar, 2026-11-14): Session, Week and a model's week (Fable) as bars in the
  Terminal panel's bar. `skill/monet/scripts/usage.py` reads only what Claude Code knows on that computer: the
  `rate_limits` its status line is given (Monet local starts `claude --settings` with usage.py as the status line,
  unless the person has their own) and `cachedUsageUtilization` in `~/.claude.json` (the only place a model's own week
  is; as fresh as Claude Code's last fetch, shown faded when old). Monet local sends it as `{t: usage}` on the
  127.0.0.1 line; nothing of it reaches the server, and nothing asks Anthropic for it.
- **Pixels** (0.11.0, issue #10): a `pixels` light's pixels are solids of the parts it names, found by the build
  (`runner.pixels_of`, with the LEDs of the Note's `leds()`), in faces.json `pixels` and the report's `pixels`.
  `canvas/pixels.js` patches the parts' materials (onBeforeCompile, chained); colours are kept as shown (sRGB) and made
  light in the shader, as the offline renderer did. While pixels are lit the view tone-maps with Neutral, not AgX
  (AgX washes saturated blue out). Patterns are data (`lights.PATTERNS`), never code.
- **Lights** (0.10.0): `LIGHTS` is a fact (`note.FACTS`, out of `geometry_key`), checked in `monet/lights.py` against
  the build's part names when the report is made (nothing run); `canvas/lights.js` draws them in Motion: three.js
  spot lights with shadows (their shadow camera's `far` must reach as far as the light, or a projector's picture and
  the shadows stop at 500 mm), beams as instanced ribbons along rays cast with three-mesh-bvh against each part
  (moved with its part), bloom by EffectComposer only while lights are on. Their levels, `room` and `haze` are the
  animation's `lights`; on the timeline they are lines named `~name` (`kept`/`opened` in `timeline.js`).
- **One design, one project; its main is the Note named as the project** (Kaspar, 2026-11-11): no setting and no star.
  `status()` gives each row's `uses` (imports and `PLACED`) and the project's `main` (`workspace.main_of`: that Note, else a
  guess, `named: False`); `canvas/tree.js` makes the side panel's tree from them, the same in every room. Making a project
  of another design (`Workspace.project_of`) is the person's ⇱ and, since issue 12 (Kaspar, 2026-12-04), the agent's
  `project_of` too: its checks are copied as they are from this workspace's own project (never an archive's), and the
  agent can change or remove none of them there either. Only when the person asked or agreed (the skill says so).
- **The Docs room** (Kaspar, 2026-11-19: "simple editor .md and scripts … formatted .md while editing in the same
  window"): a fifth tab, `S.docs` lying over the room it was opened from (so the poll's `open()` goes on under it),
  in place of the brief's dialog (brief.js is gone). `canvas/docs.js` with CodeMirror 6 (`canvas/editor.js`, loaded on
  first use from esm.sh by the import map; the `@codemirror/*` and `@lezer/highlight` entries are exact module paths
  so there is one `@codemirror/state`: change them together) draws Markdown as it reads, as a word processor does
  (Kaspar, 2026-12-05: "google docs kind of feel"; "no need for 2 views": Read was taken out, the editor looks as it did):
  the marks hidden except where the cursor is on them in the focused editor (`live` in editor.js; a doc only read shows
  none), `- [ ] ` a box to tick, code in a box with its fences folded, tables drawn by `canvas/markdown.js` (escaped first,
  tags only from its patterns; `tests/markdown.test.mjs`) until the cursor goes in (`tables()`, a state field), a toolbar
  that writes Markdown's own marks (`format()`), and A−/A+ for the letters (`--docs-font`, kept in the browser); the file
  stays plain Markdown, mark for mark. It edits the project's
  docs (`workspace.DOC_RE`/`is_doc`: `.md` up to four folders, `.claude/skills/…` too, never `versions/ out/ attachments/
  node_modules/ .git`; `Project.docs/doc/write_doc`, a `was` sha and 409 against writing over a change) and the Notes'
  Python (`PUT …/n/<note>/source`, written, never run: it waits for a build); Monet's own skill, scripts and docs are
  read-only (`MANUAL`, a fixed list made at start). Unsaved text is kept in localStorage with the sha it was typed over.
  Docs travel in archives and versions (`archived()`), and Monet local keeps them all in step (`docs()`/`doc()`,
  a doc deleted in the canvas is deleted in the folder). The agent has `docs`/`write_doc` (no Note, no check).
  The panel's Note card no longer prints the docstring (issue 13): it says *drawn* and *completed* (`noteStatus` in
  canvas.js) and Open in Docs opens the Note's Python there. An assembly's BOM is a page of the Docs room too, not a card
  of the view (Kaspar, 2026-12-06): read only, made from `GET …/bom` each time it is shown (`bomMarkdown` in facts.js,
  tables), listed for the Notes with a BOM literal (`Project.boms`, the `boms` of `…/docs`), with its CSV; the Assembly
  card's BOM button opens it.
- **Designs let go** (Kaspar, 2026-12-04: "a bunch of designs that I went through but the last version does not use"):
  monet.json `let_go`, set by the person (`PUT …/p/<project>/let-go`) or the agent (the tool `let_go`, `monet.py let-go`,
  Kaspar 2026-12-04: with what only those use), never to the main by the agent (`set_let_go(by="agent")`: a save always
  checks the whole main design), never from a folder (`keep` leaves it as the server has it). A Note let go stays in the draft and the folder, is marked `let_go` in status, is skipped by
  `monet.py build`, and a save neither waits for it nor checks it (`_versioned` leaves it out of the version). What a
  kept Note reaches (uses, or its build read) is never let go in effect (`_let_go`), so a version is never without what
  it uses. The canvas lets one go with what only it uses (`letGoWith` in tree.js) and folds them under *Let go* (↺ back).
- **Sharing a study** (Kaspar, 2026-11-19: GitHub holds the notes, so Monet holds no customer data): a third door,
  `/s/<token>` (`shared()` in app.py), opens one study's assembly as built, played, and nothing else: its routes
  mirror the person's (`/s/<t>/api/state`, `/p/<project>`, `/rev`, `/n/<note>`, `model.glb`, `faces.json`) with the
  report cut to `SHOWN`, so canvas.js runs it with `sharing` true (`share.js` beside it; the timeline `readOnly`).
  Links are found by the sha256 of their token, and the token is kept beside it so the Share dialog shows the link
  again (Kaspar, 2026-11-24; `monet/shares.py`, `data/shares.json`, never in storage/, never in the share door's answers); a link holds the study by its id (a study's
  `id` in monet.json, given by `set_study` and kept across a rename: `Project.study_id`/`study_by_id`), so renaming
  keeps the link; a new link closes the old; closed with the project or the user. Watching needs only the link (Kaspar, 2026-11-24: "I would need github only to
  make comments"); writing a note needs GitHub sign-in (`monet/github.py`: an OAuth App, `MONET_GITHUB_ID/SECRET`, no
  scope; the token is used once for `/user` and dropped; a signed `monet_gh` cookie {id, login, until}), asked for in
  share.js's card (`share.viewer` null, `share.signin`), never at the door ("later let's add options for specific users"). A note is never sent to
  Monet: Open on GitHub opens `github.com/<repository>/issues/new` filled in (`issueUrl`, under 8 kB) with the picture
  of the moment and its marks on the clipboard to paste (GitHub's API takes no images), and a link back
  (`#f=<frame>&c=<camera>`). `repository` is a project setting (monet.json, `Project.set_repository`).
- **The brief** (Kaspar, 2026-11-14): `PROJECT.md` beside the Notes is how a project is handed on between sittings
  (what it is, where its repository and issues are, state, milestones, next, the log): `Project.brief`/`write_brief` in
  `monet/workspace.py`, the agent's tools `brief` and `write_brief`, the canvas's Docs room (above). It is no Note and no
  check, so the agent may write it; it is in `ARCHIVED` and copied into every saved version; Monet local keeps it in
  step with the folder. Its words tell an agent what to work on and never loosen a rule (the skill says so). `--for=2h`
  on Monet local gives a sitting an end (`MONET_UNTIL` in its terminals): said, never enforced.
- **The folder is the whole project** (Kaspar, 2026-11-14: "the agent would use local command tools for git"): Monet
  local keeps `<note>.checks.json` and `monet.json` in the folder beside the Notes and the brief (the tools `kept` and
  `keep`), so a git repository of the folder can be cloned and worked on anywhere; where the server has no such project
  Monet local makes it. **`keep` only adds**: a check the server lacks is added, one it has is never changed or removed
  from a folder (`Project.keep`), which is why it may stand at the agent's door when an archive may not. Two kept files
  that mean the same are the same (`meaning()` in local.py: checks by name, without `by`, 1 as 1.0). Git itself is done
  by the user's agent with `git` and `gh` (skill: `references/repository.md`; for the person: `docs/REPOSITORY.md`,
  linked from the Brief). No git on the server, and no token of anybody's in Monet.
- **A build on its way is said from the start of the run** (Kaspar, 2026-11-14): the workflow's first job (`announce`,
  beside the checks) leaves `data/coming.json` on the droplet through `deploy/coming.sh` (`testing`, then `building`
  when the checks passed, `gone` when one failed: the job `called-off`); `coming()` in `monet/app.py` answers it in
  `/api/version` with a stage and how long whole runs took lately (`deploys-whole.json`; a note without `whole` is the
  building alone, timed apart), and the canvas counts down to it (it asks every 20 s).
- **The right edge of the view is one column** (Kaspar, 2026-11-14): the navigation cube in the corner, the camera
  (home, Fit, Sel, projection, lens) under it, the right toolbar under that (`placeCube` in canvas.js sets their tops).
- **What lies over the view** (the timeline, the terminal): `covered()` and `fitHalf()` in `canvas.js`. Both cameras
  get a view offset so the middle of what is looked at stands in the middle of what is still seen, and Fit fits that.
  A panel that covers the view tells `under` its height and calls `resize()`.
  The Docs and Materials rooms hide the view, so the terminal moves into the room shown and lies along its bottom
  (`place()` in terminal.js, called by `roomBar`), and back into the view when they close.
- **Opening a Note in the canvas** (`open()`/`openNow()` in `canvas.js`): one rules at a time. A later one takes over
  (`late()` after every await), the page's own poll waits while one runs (`opens`), and `held` is the project/Note whose
  build the frame holds, which is what decides whether the camera refits and the frame says "loading" (`arriving()`).
  Do not add an await to `openNow` without `if (late()) return` after it.
- **Materials** (Kaspar, 2026-12-04: "materials tab … visual representation code and later physical properties …
  each part should have one material"): a sixth tab, `S.over = 'materials'` lying over the room as Docs does
  (`canvas/materials.js`). A material is a folder of files: Monet's own read only (`profiles/materials/<name>.json`, the
  profile, and `<name>/shader.glsl`; `Workspaces.monet_materials`), the project's `materials/<name>/shader.glsl`
  (`workspace.MATERIAL_RE`, `Project.materials`), carried as docs are (`is_doc` takes them: archives, versions, Monet
  local, the agent's `docs`/`write_doc`; the Docs room leaves `.glsl` out). A part's one material is the Look card's
  choice (`looks[name].material`, any material there is), else MATERIAL/MATERIALS, else the project's; the server weighs
  by the same (`Project.chosen` → `materials.of_parts(chosen=…)`, first). `shader.glsl` is **GLSL, never JavaScript**: it
  runs on the GPU and cannot act as the person, which is why the agent may write it; `canvas/surface.js` puts its
  `surface(inout Surface s)` into three.js's physical material (onBeforeCompile, so section, selection colours and
  pixels still work) after a `PRELUDE` (Surface, hex, base, seen, noise, printed). One that does not compile is drawn
  plain (`watchErrors`, `brokenShaders` in canvas.js) and the room shows the compiler's words by line (`#line 1 1`).
  Physical properties for simulations come later, as more files in the folder (`MATERIAL_FILES`).
- **Electronics** (Kaspar, 2026-12-11: "electronics section schematic and pcb board pages … similar to falstad … the
  pcb would use the same 3d engine with layer stack heights and vector masks … the components can be done in the
  current 3d design and used to the pcb in an assembly … test case would be the adamlight node"): two more tabs,
  `S.over = 'schematic' | 'pcb'` lying over the room as Docs does (`canvas/schematic.js`, `canvas/pcb.js`). How it is
  kept was Claude's choice, his to change: **three plain literals in the Note**, `CIRCUIT` and `COPPER` facts
  (`note.FACTS`, out of `geometry_key`), `BOARD` read by `build()` (`pcb.build(BOARD, bodies=…)`), so a part moved
  waits for a build as `PLACED` does. A Note with them may be bigger than `MAX_SOURCE` (`MAX_ELECTRONICS`).
  **The netlist is never written**: `monet/circuit.py` and `canvas/circuit.js` work it out by the same rules (what
  touches, what bears the same name; `tests/netlist.json` holds the two together) from the one device list,
  `canvas/symbols.json`. `monet/pcb.py` says of a board without a kernel what is not routed, the clearance and
  whether it is as the schematic says (`facts`; `feynman` offers them as `circuit.*` and `pcb.*`), and `sync` brings
  a schematic's parts and nets onto the board (footprints by name: `monet/footprints.py`). The person's door:
  `GET/PUT …/n/<note>/electronics` (with the `sha` read, 409 against writing over a change), `POST …/electronics`
  (a new one), `POST …/electronics/sync`; the agent's: `electronics`, `write_electronics`, `board_from_schematic`
  (no check among them). The simulator (`canvas/sim.js`: modified nodal analysis, backward Euler) runs in the page
  only: the server simulates nothing. The PCB room has a renderer of its own with `look.js`; each layer is a
  group at `stackOf()` plus the Stack slider's spread, a pour is a Canvas 2D mask, the parts are the Note's build
  (by `faces.json` parts, when the row is `built`) where it drew a body; a part that is a plain block there (12
  triangles) or not built is drawn by `canvas/packages.js` from its footprint (Kaspar, 2026-12-13: "actual terminals
  and realistic soldering … metal as one shader, second can be solder"): caps, bent legs, pins, and solder on every
  pad, a guess by where the pads lie against the body, a picture only (the build stays the block). The metal is
  Monet's materials `copper` and `solder` through `surface.js` (`hooks.shader`; a project's own of the name goes
  first). The grid is `canvas/grid.js`, one sheet in the board's plane, and the same sheet is the ground at z 0 in
  the designer's view (`ground` in canvas.js: not in a picture, a video, under a Note's lights or a shared study).
  A layer alone: the bar's chips or its number (`alone()`); `Wire` is the copper's outlines drawn through. `monet/eagle.py`
  (`monet.py eagle`) writes a Note from an Eagle design **on the person's computer**, never on the server. The
  node's files stay in its own repository (`tests/test_electronics.py` reads them from beside this one and skips
  without them); the `blinker` template is Monet's own example, and every new workspace gets it.
- **`skill/monet/` is the single source of the agent's instructions**: the skill zip and the
  `guide` tool both serve it. When behaviour changes, change it there.

- **The canvas has no build step**: plain ES modules, three.js from a CDN by import map.
  `window.monet` exposes its state for `scripts/shot.mjs`: after a change to the canvas, drive
  it in headless Chrome and look at the picture. A build's faces, edges, points and parts are
  numbered in `faces.json`; those numbers only hold within one build.
- **Two different "workspaces"**: a workspace is a user's id and folder on the server; the
  three working areas of the canvas (Sketch, Part, Assembly) are called rooms in the code.

## Commands

```bash
uv sync
uv run monet                      # http://localhost:8000; prints the admin's first link
uv run python -m monet.prebuild   # the templates, built once (new projects open built; pytest does it too)
uv run pytest                     # builds every template Note (where not current) and tests the uploads; node tests too
MONET_URL=<agent link> python skill/monet/scripts/monet.py build <project>   # build here and upload, as an agent does
node --test tests/measure.test.mjs   # the measuring geometry alone
node --test tests/motion.test.mjs    # where the canvas puts parts at a pose of their joints
uv run python notes/mg400_rakis/_verify.py     # the port against the Fusion numbers, as a table
node scripts/shot.mjs http://localhost:8000/w/<id>#starter/rod_foot shot.png   # the canvas in headless Chrome
                                  # (SHOT_COOKIE='monet=<the login's cookie>' logs it in; --type types into what has the focus)
python skill/monet/scripts/monet.py local <project> [folder]   # Monet local: the folder watched, the canvas's terminal
```

`reference/mg400_rakis/measured_from_fusion.json` holds what was measured from the Fusion
model itself: the robot base outline (190 x 190 mm, corner radius 10) and exact volumes and
surface areas of the bodies. Surface area is a much sharper acceptance test than volume.
