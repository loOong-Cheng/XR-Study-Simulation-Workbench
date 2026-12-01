# External XR execution

The executor runs real agent sessions through the built-in **WebXR** runtime or through a **study bridge** set for an engine runtime in **Settings**, on the machine that runs the engine (see [MCP runtimes used by the executor](#mcp-runtimes-used-by-the-executor)). Suite 2 ships a Unity bridge; no Unreal or visionOS bridge is included, and no headset, OpenXR or Meta runtime connection has been verified. A runtime that is not configured fails explicitly and names itself. **Simulate** produces invented runs (`syntheticResults`), always marked synthetic. `RuntimeAdapter` and `ProtocolGate` in `src/core/protocol.ts` are an optional library contract for a controller of your own; the executor does not use them (the study server applies the same rule, no forecast before the required cases, to the trace).

## Engine, runtime and observation are separate

| Axis        | Examples                                                            | What to record                                                                        |
| ----------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| Engine      | Unreal, Unity, custom                                               | Engine version, project/build snapshot, study controls                                |
| Runtime     | Meta XR Simulator, compatible OpenXR runtime, editor-only emulation | Runtime/SDK version, device profile, actual supported extensions and capabilities     |
| Observation | Mono image, synchronized stereo pair                                | Delivered eye images, resolution, per-eye geometry, timestamps, screenshot provenance |

Meta XR Simulator is a vendor-specific OpenXR simulation option. It supports Unreal and Unity in documented configurations; do not infer support for every engine, OS or headset. Current Unreal editor integration is Windows-based. Unity documentation includes Windows and Apple Silicon macOS. Confirm pinned versions on the actual machine.

Unreal's editor preview can also use stereo emulation, while Unity has separate facilities for input simulation and mock stereo rendering. A stereo mirror window is not, by itself, evidence that two-eye observations reached the agent. Meta's current recording CLI defaults to one eye unless both are requested. A mock runtime does not reproduce headset optics, physical discomfort or human stereopsis.

Primary documentation reviewed for this design (22 November 2026):

- [Meta XR Simulator for Unreal](https://developers.meta.com/vr/documentation/unreal/xrsim-getting-started/)
- [Meta XR Simulator for Unity](https://developers.meta.com/vr/documentation/unity/unity-simulate-xrsim/)
- [Meta VR CLI](https://github.com/meta-quest/agentic-tools/blob/main/docs/metavr-cli.md)
- [Epic stereo-rendering profiling guide](https://dev.epicgames.com/community/learning/tutorials/bOLv/unreal-engine-profiling-with-stereo-rendering-xr)
- [Unity Mock HMD](https://docs.unity3d.com/Packages/com.unity.xr.mock-hmd@1.3/manual/index.html)
- [Unity XR Device Simulator](https://docs.unity3d.com/Packages/com.unity.xr.interaction.toolkit@3.0/manual/xr-device-simulator-overview.html)

These links document vendor facilities, not successful integration tests performed by this repository.

## MCP runtimes used by the executor

The executor runs each agent session as headless Claude Code with exactly two kinds of MCP server:

- **study** (`src/runtimes/study-mcp.ts`, always): `list_files` / `read_file` limited to the permitted project folder, and `submit_forecast`, which checks that the forecast covers every design × each measure the configuration predicts and ends the session. It enforces the tool budget and writes the audit trace. Paths are checked after resolving symlinks, so a link cannot lead out of the folder. Files named `human.json`, and the `campaigns/`, `runs/` and `deleted/` folders of any study folder, are never listed or read (`src/runtimes/guard.ts`). The built-in WebXR runtime serves its app folder under the same rule. A study bridge that reads files for the agent should do the same.
- **the configuration's runtime**:

| Runtime | Server | Notes |
| --- | --- | --- |
| `webxr` | Built in: `src/runtimes/webxr-mcp.ts` | Serves the app folder from `workspace.json`, drives it in headless Chrome over the DevTools protocol and calls the app's `window.xrStudy` ([contract below](#the-windowxrstudy-contract)). The tools follow what the app declares. Mono screenshots only. |
| `unreal` | Your Unreal MCP, wrapped in a study bridge (below) | Set in Settings on the machine that runs Unreal. |
| `unity` | A study bridge (below), set in Settings → Runtimes → unity | Suite 2 ships one: `examples/selection/runtime/bridge.py` (Python, standard library) drives the included Unity project in Play mode; no third-party Unity MCP is needed (`examples/selection/UNITY_SETUP.md`). Until it is set: "Unity MCP runtime is not configured". |
| `visionos` | A visionOS simulator MCP server | Not configured: Apple Vision Pro needs a visionOS simulator runtime. |

A runtime for another engine is a **study bridge** (below). It offers participant-like tools (open a design, look or move, screenshot, act, task state) and logs the audit trace events listed under [What it logs](#what-it-logs-the-audit-trace).

## The window.xrStudy contract

The built-in WebXR runtime serves a study's app folder, opens it in headless Chrome (1280 × 720) and plays it through one JavaScript object, `window.xrStudy`. Any app works: a three.js scene, a canvas, plain HTML. `examples/graphics-quality/webxr-app/main.js` is a complete example.

### Declare the app in workspace.json

```json
"app": {
  "serve": "app",
  "query": "?width={condition}&study=1&participant={participant}",
  "capabilities": ["pointer-xy", "phase-events", "quality-lock"],
  "actions": [{ "name": "teleport", "description": "Teleport to a marker", "params": { "to": "marker name" }, "scored": true }],
  "instructions": "Targets are small circles on a ring; the blue one is active."
}
```

- `serve`: the app folder (inside the study folder); `query`: the URL per design (`{condition}` is the design ID; `{participant}` the person of an individual job, `population` otherwise).
- `capabilities`: what the app provides. The agent gets only the tools of declared capabilities, the runtime reports them in its `runtime` trace event, and the executor blocks configurations whose study requires a capability (`study.json` → `runtime.requiredCapabilities`) the app does not declare. `study-check`, Agent configurations and Freeze warn about such a gap before that, and the runtime's card on Run agents says "Ready, but the study requires …" (Simulate still runs: it needs no runtime). Without `capabilities`, the app is taken to provide the basic contract: `look`, `pointer-select`, `phase-events`. `screenshot` is always provided (Chrome takes the screenshots).
- `actions`: the app's own task actions (below). Declaring any adds the `actions` capability; an app that lists its actions only at run time (`actions()`) declares `actions` in `capabilities`.
- `instructions`: how to use the app's controls, shown to agents with the tool descriptions (the WebXR runtime has no Settings entry for this).
- `settleMs` (optional, default 3000, at most 30000): how long a transition may follow the agent's last action, in milliseconds (see [Delayed transitions](#delayed-transitions)).
- `pointer` (optional, off by default): a motor-noise model for clicks (see [Motor noise](#motor-noise-optional)).
- `idleFps` (optional, default 0, at most 60): animation frames per second the app gets between tool calls (see [Frames on demand](#frames-on-demand)). 60 draws every frame, as without pacing.
- In `actions`, `"safe": true` (with `"example"` arguments) marks an action that `app-check` may run once (see [Before the first real session](#before-the-first-real-session)).

`settleMs`, `pointer`, `idleFps` and the declarations above are part of the campaign's fingerprint of the app: changing them after a freeze refuses app sessions until you freeze again or continue.

| Capability | The app implements | The agent gets |
| --- | --- | --- |
| `screenshot` | nothing (always provided) | `screenshot` |
| `look` | `look(azimuth, polar)` | `look` |
| `pointer-select` | `listObjects()`, `select(id)` | `list_objects`, `select(object)` by neutral ID |
| `pointer-xy` | optionally `pointer(x, y, kind)`; otherwise its own mouse handlers | `point_at(x, y)`, `click(x, y)` |
| `actions` | `act(name, args)`, optionally `actions()` | `act(name, args)` |
| `phase-events` | `getState()` with `phase`, `trial`, `done` | (the practice and main tasks are told apart) |
| `quality-lock` | the design is fixed by the URL; the participant cannot switch it | (a promise the runtime cannot check) |

Every app gets `open_design`, `screenshot` and `app_state`. For a pointing study (target width as the design), declare `pointer-xy` and not `pointer-select`: selecting by ID makes a miss impossible. Even so, a click lands exactly on the pixel the agent asks for: an agent that works out a target's centre from the screenshot hits a 14 px target as surely as a 90 px one (real sessions hit 69 of 69). Target width then reaches the agent only through what it sees, not through motor noise. If the study needs endpoint scatter, declare a [motor-noise model](#motor-noise-optional) (`app.pointer`).

### Functions

Every function may return a value or a Promise (resolve it when the action is done, for example after an animated walk).

- **`getState()`** (required). Fields the runtime reads:
  - `phase` (string): the phase the participant is in, `"practice"` during practice.
  - `trial` (number): the trial or block counter.
  - `done` (boolean): this design's task is finished.
  - `instruction` (string): the instruction shown to the participant.
  - `timeMs` (number, optional): the app's own clock; observations record it (`clock: "app"`), otherwise wall time since the design opened (`clock: "wall"`).
  - `public` (object, optional): anything else the participant sees (progress, hits and misses in a HUD), at most 4,000 characters as JSON.
  - `busy` (boolean, optional): true while a transition the app has started is still running (a fade before `done`, the pause between practice and main, an animated walk). Never shown to the agent.

  **How tasks advance.** The practice task ends when `phase` leaves `"practice"` if the app reports `"practice"`; otherwise when `trial` increases. The main task ends when `done` becomes true. From the reply that ended a design's main task on, every reply (an action, `screenshot`, `look`, `app_state`, …) ends with what to do next: "The task of Pulse is finished. Open the next design with open_design (visual)." After the last design it says to submit the forecast, or first to open again a design left unfinished earlier. Before, it came only as the error of a further action in the finished design, so an agent that only looked around never saw it (GitHub issue 10). An app that counts `trial` per target (every click) must therefore report `phase: "practice"` during practice, or the practice task ends after the first click. The runtime reads the state at the start of every tool call and, after every action, until it has not changed for 400 ms (at most 2 s) and for as long as the app reports `busy: true` (at most `settleMs`), so delayed transitions (a fade, an animated walk) land in the right task. Keep fast-changing values (clocks, animation progress) out of `public`, or each action waits the full 2 s.

  <a id="delayed-transitions"></a>**Delayed transitions.** A transition that comes later than the settle above, with nothing changing in between (the task is done 700 ms after the last click), is still counted. Before the runtime ends a task as unfinished (the agent opens the next design, or the session ends without a forecast), and when the agent submits its forecast (the study server asks the runtime to record what is pending: it writes `<job>/flush-request.json` and waits for `flush-done.json`), the runtime waits for it: while the app reports `busy: true` (at most `settleMs`), or, for an app without `busy`, until `settleMs` after the agent's last action. It stops as soon as the task ends; an app that reports `busy: false` is not waited for. Report `busy` if your app has such pauses: the runtime then waits exactly as long as needed.
- **`start()`** (required): starts the design's first task. Called once after the page loads.
- **`look(azimuth, polar)`** (`look`): azimuth in degrees around the vertical axis (0 = the starting direction), polar in degrees down from straight up (0 = up, 90 = level, 180 = down). The runtime passes the full range; the app limits it and may return the view it applied (`{azimuth, polar}`), which the agent is told.
- **`listObjects()`** (`pointer-select`, optional otherwise): `[{id, x, y, onScreen, visible, public}]`, with `x`, `y` the screen position from 0 to 1 from the top-left corner. The app decides visibility: an object behind a wall should report `visible: false`, and then its position is not shown. The runtime calls it before `start()`, after it and whenever the agent lists objects. It draws neutral IDs (`obj-1 …`) afresh for every design, in a random order; objects that appear later get the next IDs, and existing IDs never change. The mapping is written to `object-ids.jsonl` in the job folder.
- **`select(id)`** (`pointer-select`): selects an object by the app's own ID.
- **`pointer(x, y, kind)`** (`pointer-xy`, optional): `kind` is `"move"`, `"down"` or `"up"`; `x`, `y` from 0 to 1 from the top-left corner. Reply to `"move"` with `{over: <the app's object ID or null>}` and to `"up"` with the outcome. The agent is told `over` as a neutral ID only when the app also has `listObjects()` (the IDs are drawn from it); without it, any object under the pointer is reported as `"an object"`. Without `pointer`, the runtime sends real mouse events (move, press, release, click) at that point, which the app's own handlers for human participants receive; it then records no outcome, and counts the click as an answer when the app's state changed. Either way the runtime draws a crosshair at the pointer, so screenshots show it.
- **`act(name, args)`** (`actions`): performs one of the app's actions. Every string in `args`, at any depth, that is exactly a neutral ID shown for this design (`"obj-3"`) reaches the app as the app's own ID; everything else passes unchanged. The trace keeps the arguments as the agent sent them. **`actions()`** (optional) lists more actions at run time, in the same shape as `workspace.json` → `app.actions`: `{name, description, params, scored}`. `scored: false` marks an action that is not a task answer (turning, walking); the default is true. Declare required actions in `workspace.json`, so `study-check` can check them before any session.
- **`log()`** (optional): the app's own log, any JSON. The runtime saves it to `app-logs/<n>-<design>.json` in the job folder as `{design, opened, savedAt, entries}` (`entries` is what `log()` returned) when the main task ends, when the agent leaves a design and when the session ends. It never reaches the agent. *Save runs as zip* exports it, and loading a runs zip refuses an app log of another shape.

**Replies.** `select`, `pointer`, `act` (and `look`, see above) may reply with `{accepted, correct, hit, reason, over, public}`. `accepted: false` means the app refused (no active trial, a wall in the way): the action is recorded as not completed and not an answer (`completed: false`, `scored: false`). `correct` / `hit` is the feedback the participant gets; return them only if the participant perceives them (a flash, a sound).

<a id="frames-on-demand"></a>### Frames on demand

Chrome renders the app in software on the CPU (SwiftShader), so an app that draws on every animation frame keeps several cores busy for each session, and a detailed scene takes seconds per frame. The runtime therefore paces the page's `requestAnimationFrame`:

- **One fresh frame** before every screenshot and after every pointer move, so a screenshot shows the current state (the same image as with every frame drawn).
- **Full rate** while the runtime waits for a transition after an action (`select`, `click`, `act`, `open_design`) and before it ends a task as unfinished.
- **None** otherwise: between tool calls the app gets `idleFps` frames a second (`workspace.json` → `app.idleFps`, default 0).

Time runs as usual: an app that animates by time (`performance.now()`, a `THREE.Clock`) is in the same state at its next frame, only drawn less often. Timers (`setTimeout`) and event handlers are not paced. An app whose logic advances per frame between the agent's actions (camera damping, a physics step per frame, an object that moves while the participant waits) sets `idleFps`, up to 60. The WebXR runtime and its Chrome run below normal priority, and by default one WebXR session runs per 4 logical cores (Settings → Runtimes → webxr sessions at the same time).

### What reaches the agent

Only the documented fields above, with object IDs replaced by neutral ones: from `getState` (`phase`, `trial`, `done`, `instruction`, `public`), `listObjects` (`id`, `x`, `y`, `onScreen`, `visible`, `public`) and the replies. Everything else an app returns (internal IDs, answers, materials, layouts, its clock) stays in the browser. The app's code itself is another matter: a configuration that reads the project folder can read the task logic. Give app configurations no project files, or keep the task order and answers in data the agent cannot read; see `docs/methodology.md` (audit).

Screenshots show the whole page, so anything the app draws over the scene for a desktop browser reaches the agent too. three.js's `VRButton`, for example, says "VR NOT SUPPORTED" at the bottom centre in the runtime's Chrome, over whatever the scene shows there. The example apps add it only where the browser can enter VR, which a headset still does:

```js
navigator.xr?.isSessionSupported("immersive-vr").then((ok) => ok && document.body.appendChild(VRButton.createButton(renderer)), () => {});
```

### Motor noise (optional)

Without a model, clicks land where the agent asks. A study can declare endpoint scatter for `click` in `workspace.json` → `app.pointer`; it is a **modelling assumption the researcher chooses** (see `docs/methodology.md`), off by default:

```json
"pointer": { "scatter": "gaussian", "sdPx": 6 }
"pointer": { "scatter": "fitts", "effectiveWidthPx": { "small": 14, "medium": 36, "large": 90 } }
```

- `gaussian`: each click lands at the requested point plus an isotropic Gaussian offset with `sdPx` (CSS pixels, per axis) as its standard deviation.
- `fitts`: the same Gaussian, with the SD derived from an effective target width as in ISO 9241-9 (SD = `effectiveWidthPx` / 4.133, so about 96% of clicks fall within that width along an axis).
- Either value may be one number or one per design ID; a design without one gets no scatter. Clicks stay on the screen.
- Only `click` is scattered (the endpoint of an aimed movement); `point_at` moves the pointer exactly, and a click after it is scattered like any other. The crosshair is drawn where the click landed.
- The generator is seeded per job (from the job ID, recorded in `job.json` → `webxr.pointer.seed`), so every attempt of a job draws the same scatter, and the trace records both points: `args: {x, y, landed: {x, y}}`.

### What the runtime logs

`trace.jsonl` gets the `runtime`, `phase`, `case-start`, `observation`, `action` and `case-end` events of the [bridge contract](#study-bridge-contract). Action names: `look-around` (`look`), `point` (`point_at`), `select-target` (`select`, `click`), the app's own action names (`act`), and `complete-task` when the app moves on. Each action carries `scored` (a task answer), `completed` (false when the app refused), `result` (the documented reply, or null) and `args` (the neutral object ID, the point, with `landed` under a motor-noise model, or the action's arguments). A task the agent leaves before the app reports it done ends with `submitted: false`. Use these names in the cases' `requiredActions`; `study-check` warns about required actions the runtime never records for the declared app. The `runtime` event reports the device `webxr-desktop-browser-1280x720` (Chrome at 1280 × 720), and the audit compares it exactly with `study.json` → `runtime.deviceProfile`. A WebXR study therefore sets its device to that value, not to the participants' headset (which belongs in the study's description); otherwise every real app session is a protocol deviation. `study-check`, the API's `warnings`, the freeze response, the website and `app-check` say so before any session runs, and a session's row in **Run agents** names each deviation of its runtime report.

**Freezing.** A campaign fingerprints the app folder (every file except dot files and OS clutter such as `Thumbs.db` and `desktop.ini`), the query and the declarations; the runtime serves only those files. If any of them changes after the freeze, app sessions are refused until you freeze a new campaign or continue; a continuation runs the configurations that play the app again (their finished runs played the old version), in the website and with `campaign-continue`.

## Study bridge contract

An engine MCP server (for example ue-mcp) usually offers editor tools: spawn actors, run console commands, take screenshots. A forecasting agent needs a **participant session** instead. A **study bridge** turns one into the other. It is a small stdio MCP server, in any language, that:
- connects to the engine (its MCP server, or an endpoint inside the engine project);
- knows how this study's designs are loaded;
- logs what the agent did, in the shapes the audit checks.

Everything the audit checks is in this section; a bridge written from it passes. **Start from the tested template** [`examples/bridge-template/`](../examples/bridge-template/): `bridge.mjs` is a complete bridge (Node 22, standard library) and `engine.mjs` a stand-in engine you replace with the connection to yours; `test/bridge.test.ts` runs it through the executor and the audit, mono and stereo. Suite 2's [`examples/selection/runtime/bridge.py`](../examples/selection/runtime/bridge.py) is a Python bridge for a real Unity project.

### How the executor starts it

The bridge is the runtime's command in Settings, for example `node` with arguments `private/studies/my-study/runtime/bridge.mjs {jobFile}`, or `python` with `examples/selection/runtime/bridge.py {jobFile} --project <Unity project>`. A relative path is resolved against the repository. For every session:
- `{jobDir}`, `{jobFile}` and `{trace}` in the arguments are replaced with that session's paths;
- the same paths arrive as the environment variables `XR_STUDY_JOB_DIR`, `XR_STUDY_JOB_FILE` and `XR_STUDY_TRACE`, and `XR_STUDY_JOB` names the session (every process of a session carries it);
- the agent can call only the bridge's tools, as `mcp__<runtime>__<tool>`, besides the study server's;
- Claude Code starts the bridge through the executor's wrapper (`dist/runtimes/bridge-proxy.js`). It passes every byte through unchanged and records in `<job>/bridge.jsonl` each start of the bridge (`{"type": "start", "pid"}`), its first answer to `tools/list` (`{"type": "ready"}`), the session ending it (`{"type": "stop", "by": "stdin-closed" | "signal"}`) and its end (`{"type": "exit", "code", "signal"}`; when the wrapper itself is ended first, it writes the `exit` line on its way out, with `code` null). The bridge's stderr is kept in `<job>/bridge-stderr.log`.
- **A bridge that cannot start stops the session at once.** If it ends before it ever answered (a missing program, a Python error on import, on Windows the Microsoft Store stub `python`), the executor stops the session and fails it with the bridge's last lines of stderr, instead of letting the agent go on without the app. A bridge that runs but does not answer `tools/list` within `startupSeconds` fails the session too. `node scripts/setup.mjs` replaces a bare `python`/`py` command with this machine's interpreter.

**stdout is the MCP channel.** Write only JSON-RPC messages there, one per line. Log everything else to stderr; a stray `print` on stdout breaks the session.

**Answer `initialize` and `tools/list` at once**, and connect to the engine on the first tool call. Claude Code starts MCP servers in the background; a server that has not answered when the model's first turn begins shows as "pending". A bridge that has not answered `tools/list` within the startup time (`startupSeconds`, default 60) fails the session: "The Unity bridge did not start (no answer to tools/list within 60 s)", with its last stderr lines.

### Settings

`private/settings.json` → `runtimes.<unreal|unity|visionos>` (also on the website's Settings page):

| Key | Meaning |
| --- | --- |
| `command` | Program that starts the bridge (`node`, `python`, a path). Empty: the runtime is not configured. |
| `args` | Arguments; `{jobDir}`, `{jobFile}` and `{trace}` are replaced per session. |
| `capabilities` | What the bridge really provides, e.g. `["screenshot", "phase-events", "stereo-capture"]`. The executor blocks configurations whose study requires a capability the runtime does not declare; stereo configurations need `stereo-capture`. The audit compares the bridge's own `runtime` event, not this list. |
| `instructions` | One or two sentences for the agent on how to use the bridge's tools (added to the session's instructions). |
| `timeoutMinutes` | Time limit per session (default 90 for Unreal, Unity and visionOS, or the global limit if higher). |
| `maxParallel` | Sessions on this runtime at once, across all campaigns (default 1: one editor hosts one Play session, so two campaigns never drive it at once; app-free sessions keep running alongside). Settings → Parallel sessions is likewise one limit for all campaigns together; a campaign whose sessions wait for a slot another campaign holds says so ("waiting for a free slot"). |
| `startupSeconds` | Seconds the bridge has to answer `tools/list` (default 60). |
| `note` | Free text for you. |

```json
{ "runtimes": { "unity": {
  "command": "node",
  "args": ["private/studies/my-study/runtime/bridge.mjs", "{jobFile}"],
  "capabilities": ["screenshot", "head-pose", "controller-input", "stereo-capture", "phase-events"],
  "instructions": "Open each design with open_design; act performs the task's actions.",
  "timeoutMinutes": 90, "maxParallel": 1, "startupSeconds": 60 } } }
```

### What it reads: `job.json`

```json
{
  "jobId": "<job ID>",
  "budget": 150,
  "tokenBudget": 400000,
  "app": {
    "runtime": "unity",
    "observation": "stereo-pair",
    "trace": "<job-dir>/trace.jsonl",
    "screenshots": "<job-dir>/screenshots",
    "designs": [{ "id": "ray", "label": "Ray", "practice": { "caseId": "ray-practice", "phaseId": "practice" }, "main": { "caseId": "ray-main", "phaseId": "main" } }],
    "cases": [{ "caseId": "ray-practice", "conditionId": "ray", "phaseId": "practice", "requiredActions": ["select", "place"], "minActions": 2, "observeBeforeEachAction": true }]
  }
}
```

- `budget` is the tool-call cap and `tokenBudget` the token budget (or null); see [Budgets](#budgets).
- `app.observation` is `mono` or `stereo-pair`.
- `app.designs` come in the session's design order (`designOrder`): the participant's order for individual configurations, the human orders in rotation over repetitions for population configurations. `practice` or `main` is null when the design has no such case.
- `app.cases` are the cases the protocol requires, each with the action names it requires, and optionally `minActions` (the fewest scored actions, for example one answer per trial) and `observeBeforeEachAction` (an observation is needed in the case before each scored action: no answering from memory).

### Session rules

- **Designs only in the job's order**, each once; refuse any other with a short reason. That order is the session's design order (also `job.json` → `designOrder`): the participant's order for individual configurations, and for population configurations the human participants' orders in rotation over repetitions (see "Prompts and fairness" in methodology.md). Refuse anything that would reveal results (which object is the target, correctness beyond what a participant sees, other participants' data).
- **Object IDs shown to the agent are neutral and drawn afresh for every design** (for example `obj-1 … obj-N` in a random order). With the same IDs in every design, the agent selects from memory after the first one and its later task experience says nothing about the design. Log the mapping in the job folder for the audit (`object-ids.jsonl`, one line per design, and one more each time objects appear later): `{"t": <ms since 1970>, "design": "<design ID>", "shownToApp": {"obj-1": "<engine's own ID>", …}}`, the full mapping so far; the WebXR runtime adds `"added": {"obj-7": "<engine ID>"}` for objects that appeared later, and the template writes the same object as `shownToEngine`. No program reads this file: it is kept with the run (and in *Save runs as zip*) so a person can check afterwards which object the agent selected.
- **The forecast comes after the app.** For a configuration that uses the app, `submit_forecast` refuses until every case in `app.cases` has a `case-start` and then a `case-end` with `submitted: true` in the trace, and names the missing ones; a task left unfinished (`submitted: false`, for example because the agent opened the next design first) does not count and is named "started but not finished". Only when the token budget is nearly used up, or less than 10% of the tool budget is left, is a forecast accepted without them; the audit then lists the missing exposure, the executor's row says "submitted without required exposure" (also for tasks left unfinished), and the session's status is **incomplete** (see `docs/methodology.md`). Close a task in the trace as soon as the engine reports it finished, before replying to the tool call: the study server judges the trace as it is when the forecast arrives (only the built-in WebXR runtime is asked to flush first).

**Tools to offer.** Use participant words, not editor words:

| Tool | Does |
| --- | --- |
| `open_design` | Loads one design in a fresh state and starts its practice task |
| `look` / `move` | Changes the viewpoint the way a participant can |
| `screenshot` | Returns the current view as an image (mono, or a left/right pair for stereo) |
| `act` / `select` | Performs the task's actions; wrong actions count as errors |
| `task_state` | Returns the instruction and progress shown to the participant |

### What it logs: the audit trace

Append one JSON line per event to `XR_STUDY_TRACE`: `{"t": <ms since 1970>, "server": "<runtime>", "event": {…}}`. Lines without `event` (your own notes) are allowed and ignored. The study server writes its own lines (`source` events for files read, and the `forecast` event) to the same file.

```json
{"type": "runtime", "engine": "unity", "engineVersion": "6000.0.32f1", "backend": "editor", "deviceProfile": "quest-3", "observation": "stereo-pair", "capabilities": ["head-pose", "stereo-capture", "phase-events"], "pid": 4242}
{"type": "phase", "phaseId": "practice"}
{"type": "case-start", "caseId": "ray-practice", "phaseId": "practice"}
{"type": "observation", "caseId": "ray-practice", "phaseId": "practice", "captures": [
  {"eye": "left",  "sha256": "<64 hex>", "frameId": "<jobId>-f7", "simulationTimeMs": 51234, "eyeSeparationM": 0.063,
   "viewMatrix": [1,0,0,0, 0,1,0,0, 0,0,1,0, 0.0315,-1.6,0,1], "projectionMatrix": [1.2,0,0,0, 0,1.2,0,0, 0,0,-1.0002,-1, 0,0,-0.02,0]},
  {"eye": "right", "sha256": "<64 hex>", "frameId": "<jobId>-f7", "simulationTimeMs": 51234, "eyeSeparationM": 0.063,
   "viewMatrix": [1,0,0,0, 0,1,0,0, 0,0,1,0, -0.0315,-1.6,0,1], "projectionMatrix": [1.2,0,0,0, 0,1.2,0,0, 0,0,-1.0002,-1, 0,0,-0.02,0]}]}
{"type": "action", "caseId": "ray-practice", "phaseId": "practice", "action": "select", "completed": true, "scored": true}
{"type": "case-end", "caseId": "ray-practice", "phaseId": "practice", "submitted": true}
```

| Event | Fields and rules |
| --- | --- |
| `runtime` | `engine`, `engineVersion` (asked from the engine), `backend`, `deviceProfile`, `observation` (`mono` or `stereo-pair`), `capabilities` (list); optional `pid` and other extra fields. Write it **once per start of the bridge process**, when the engine is connected. The audit compares it with the study's frozen runtime recipe (`study.json` → `runtime`; `custom` engine or backend there means "not specified"): no report, another engine, backend, device profile or observation, a missing required capability, or `stereo-capture` missing for a stereo configuration is a deviation. A second report in one session means the bridge was started again (see [Restarts](#restarts-and-the-end-of-the-session)). The executor records this report in the run's execution record; without one it records "not reported" and copies nothing from `study.json` or Settings. |
| `phase` | `phaseId` of the case that starts next. Write it right before each `case-start`. |
| `case-start` | `caseId`, `phaseId`, from `app.designs[].practice` / `.main`. The phase must be the last `phase` event's. Visit required cases in the job's order. |
| `observation` | `caseId`, `phaseId`, `captures`. Only inside the active case (after its `case-start`, before its `case-end`). See the capture shape below. |
| `action` | `caseId`, `phaseId`, `action`, `completed`, and `scored`; optional `result` (the app's reply as the participant perceives it) and `args` (the neutral object ID, a point). Use the case's `requiredActions` names; `completed: true` only when the engine confirms it, `false` when the app refused. Each required action needs at least one completed event in its case. Log one action per answer and mark it `"scored": true` (looking, walking, teleporting and `complete-task`: `"scored": false`): the audit checks `minActions` against the scored actions and, with `observeBeforeEachAction`, an observation in the case before each of them. **A refused action** (a wall in the way, no active trial) is logged `"completed": false, "scored": false`, as the WebXR runtime does: it was no answer. The audit counts only actions that are both scored and completed, so a refused one never counts toward `minActions`, whatever its `scored`. A bridge that marks none has every completed action except `complete-task` counted. |
| `case-end` | `caseId`, `phaseId`, `submitted`: true only when the participant finished the task, false when it was left unfinished (a deviation). Every required case needs a `case-end` with `submitted: true`. |

**Captures.** Every capture has `eye`, `sha256` (64 hex characters: the SHA-256 of the image bytes the agent got), `frameId` (string) and `simulationTimeMs` (a finite number ≥ 0: the engine's simulation clock at the capture; optional `clock`: `"app"` or `"wall"`). The executor records the simulated time these clocks report as the session's `simulationTimeMs`.
- **Mono** (`observation: "mono"`): exactly one capture, `"eye": "mono"`.
- **Stereo** (`observation: "stereo-pair"`): exactly two captures, `"eye": "left"` and `"eye": "right"`, with
  - the **same `frameId` and the same `simulationTimeMs`** for both eyes;
  - `eyeSeparationM`: the eye separation **in metres**, greater than 0 and less than 0.2, **identical for both eyes** (0.063, not `ipdMm: 63`);
  - `viewMatrix` and `projectionMatrix`: each a **flat array of 16 finite numbers** (the 4×4 matrix flattened, column-major as OpenGL and Unity write it; not a nested `[[…],[…],[…],[…]]`);
  - **different view matrices** for the two eyes.
- Anything else is "Invalid or downgraded observation in <case>", and the case counts as not observed.
- **`frameId` must be unique across every job and case** of the campaign: prefix it with the job ID (`<jobId>-f<counter>`) and keep the counter in the job folder, so a restarted bridge does not count from 1 again. A reused frame ID is "Capture frame identity reused across jobs or cases" in every run that has it.
- **Screenshots** go to `app.screenshots` (`<job>/screenshots/`) so the executor page can show the latest one. Name them uniquely within the job (counter from the job folder, design, eye): a restarted bridge must not overwrite earlier ones.

**The forecast boundary.** The study server writes `{"type": "forecast"}` when it accepts the forecast. After it, the only event allowed is the closing `case-end` (`submitted: false`) of the case still open when stdin closes; the audit then records that case as not submitted. Any other event after the forecast is a deviation.

**What the audit lists as a deviation**, and where the rule is:

| Deviation | Rule |
| --- | --- |
| The runtime did not report itself / reported engine, backend, device profile, observation … | `runtime` event |
| The runtime restarted during the session | one `runtime` event per session; one start in `bridge.jsonl` |
| Case/phase mismatch; Event outside its active case | `phase`, `case-start`, `case-end` order |
| Invalid or downgraded observation; No valid observation for required case | capture shape |
| Capture frame identity reused across jobs or cases | unique `frameId` |
| Missing completed `<action>` in `<case>`; No submission for required case | `action`, `case-end` |
| Too few actions in `<case>`; scored actions without an observation since the previous one | `minActions`, `observeBeforeEachAction`, `scored` |
| Did not open any project file | a configuration whose ingredient is reading the project (`read-files` without the app, e.g. reads-project) calls `read_file` at least once. For app configurations the project is extra material: the number of files read is reported (`filesRead` in the audit), not a deviation |
| Required cases were visited outside their assigned order | design order |
| Environment/source events occurred after the forecast boundary | forecast boundary |
| Tool budget exceeded or not recorded | `calls.log`, counted up to the accepted forecast |

### Budgets

**Tool-call limit.** `budget` in `job.json` is a cap shared by every call of the session, on every server, including reading files. `<job>/calls.log` holds **one line per accepted call** (the tool's name); the study server, the WebXR runtime and a bridge all keep it. For each tool call, before doing anything:
1. take the lock: create the folder `<job>/calls.lock` (creating a folder is atomic; if it exists, wait a few milliseconds and try again; remove one older than 2 s, left by a crashed holder);
2. count the lines of `calls.log` other than `submit_forecast`;
3. if that count is already `budget` or more, refuse the call with "Tool budget of N calls is used up. Submit your forecast now." and **write nothing**;
4. otherwise append the tool's name as one line;
5. remove the lock folder, then run the call.

Each line is the tool's bare name as the server offers it (`screenshot`, `act`), never the `mcp__<server>__` name the agent sees. A refused call is never written, so `calls.log` never holds more than `budget` counted lines. When the study server accepts the forecast it records the count at that moment (`forecast.json` → `toolCalls`); the executor reports that as the session's tool calls and the audit compares it with the budget. Calls made after the forecast are reported apart (`toolCallsAfterForecast` in the execution record, and "N tool calls after the forecast was accepted" on the session's row). Calls the tool itself rejects (a design out of order, an unknown object) were accepted and count. The agent configuration page shows the fewest calls the protocol needs: each project file to read, each design to open, each required task's actions and one view per task; submitting the forecast is not counted. Beside the token budget it shows about how many tool calls that budget allows, and warns (also on Freeze, in `study-check` and when `plan` freezes) when that is fewer than the tasks need: every call re-reads the growing context, so the tokens grow with the square of the calls (the estimate is in `docs/methodology.md` → "Budgets"). It is a warning only. A task's `minActions` in `study.json` declares how many actions it needs at least (for example one answer per trial).

**Token budget.** `job.json` → `tokenBudget` is the session's token budget (all tokens: input including cache, plus output), or null. The executor keeps `<job dir>/usage.json` (`{"tokens": …, "submitNow": …}`) current from the session's stream. Once `submitNow` is true (what is left of the budget is smaller than 10% of it, or than 3.5 × the last turn's input, since the submission, a possibly rejected second one and the closing turn each re-read the context) or `tokens` reaches 90% of the budget, a bridge refuses every further tool call with "Token budget … is nearly used up. Submit your forecast now." (the study server and the WebXR runtime do this too), so the agent submits. A session that is submitting is never stopped for its budget: it has `job.json` → `submitAttempts` (3) submissions and is stopped after the last one is refused. The executor stops a session above 150% only while it still calls other tools, and never once its forecast was accepted (`usage.json` → `tokensAtSubmit`).

### Restarts and the end of the session

- **Serialize calls.** The agent may call tools in parallel; run them one at a time.
- **Time out engine calls** and say so in the reply instead of hanging.
- **Claude Code may start a crashed bridge again** within the session, without a new `tools/list`; the call that was running returns "Connection closed" to the agent. Keep the session's state in the job folder (the template and `bridge.py` use `<job>/bridge-state.json`: designs done, the current design and task, the frame counter, the object-ID mapping) and resume from it: never lose the design order. Report the `runtime` event again on reconnecting: the audit records the restart as a deviation and the executor's row says "the Unity bridge restarted during the session". A bridge that ended before the forecast and is not started again within 15 seconds stops the session, which fails with the bridge's last lines of stderr.
- **One rule for the task that was running:** start it again **from its first trial** in the fresh engine state (do not resume at the trial the crash interrupted: the engine's task state is gone), and log `phase` and `case-start` for it again, without a `case-end` for the lost run. Tell the agent in the next reply that the task starts again. The actions before the crash stay in the trace and the audit counts every scored, completed action of the case, so `minActions` may be reached partly before the restart; the restart itself is listed as a deviation. Both the template and `bridge.py` do this.
- **Nothing outlives the session.** When the bridge ends, normally or not, the executor's wrapper ends its process group (POSIX) or process tree (Windows), so an engine process the bridge started ends with it. Do not detach engine children you want ended; start a long-lived editor outside the bridge.
- **When stdin closes** (or on SIGTERM), close the case still open with `case-end` and `submitted: false`, close what the bridge started in the engine (stop Play or PIE), and exit. Write no other event then: the forecast was usually accepted before.

### Before the first real session

**A WebXR app:** run `node dist/cli.js app-check <study folder> [--design <design>]`. Without an agent, it opens each design through the built-in runtime exactly as a session would, takes a screenshot, reads the state, lists the objects, looks and points where the app declares it, runs once each action marked `"safe": true` in `app.actions` (with its `"example"` arguments; the others change the task and are left out), and reads the trace the runtime wrote. It reports problems such as a missing `window.xrStudy` function a declared capability needs, a `getState()` without `phase` or `done`, a practice task the runtime could not see end (neither phase `"practice"` nor a trial number), an app that starts in practice where the study has none, missing trace events, and a runtime report (device, backend, observation) that differs from `study.json` → `runtime`; it prints where the screenshots are, and exits with 2 while there are problems. Look at the screenshots, then run one session in the website (**Run this session only**) before all others.

**A study bridge:** test it with the template's test pattern: a stand-in `claude -p` that starts the servers from `--mcp-config`, opens each design, takes a screenshot, completes each task and submits (`test/bridge.test.ts`). Then open each design yourself once and check that `trace.jsonl` has the `runtime`, `phase`, `case-start`, `observation`, `action` and `case-end` lines above. In the website, run one session (**Run this session only**) before all others.

## Optional library contract: `RuntimeAdapter`

The executor does not use this contract: real runs go through WebXR or a study bridge (above), and a new engine needs only a bridge. For an external controller of your own, `src/core/protocol.ts` offers `RuntimeAdapter`:

1. `describe`: report engine/runtime versions and actually supported capabilities.
2. `reset`: establish a fresh session and the scheduled study state.
3. `perform`: execute approved study-specific controls and return completion events.
4. `observe`: capture the requested observations, their metadata and artifact hashes.
5. `close`: release the session and restore runtime changes.

Use `protocolForJob(plan, job)` for resolved individual ordering and `ProtocolGate(plan, job)` for the transition to forecasting. Expose only the permitted tools. Enforce budgets at the controller, not by asking the model to police itself. Record technical failures/retries separately; do not regenerate valid forecasts because they look inaccurate.

An engine connector cannot know what constitutes a task, a correct selection, an actual teleport, or a meaningful probe manipulation. A **study adapter** supplies those controls and definitions. Preserve natural human interaction paths where they matter; shortcuts that directly place objects at targets must be documented as a different interaction policy.

Verify stereo with a calibration scene and actual per-eye poses/matrices. Also inspect resolution, field of view, spatial units, input fidelity, rendered controller state and the image preprocessing performed by the model provider. State/depth access is privileged information and needs an explicit additional protocol; the mono/stereo image contract does not grant it implicitly.

## Launch checklist

- Resolve and hash approved source bytes before new forecasts. Keep target answers and other methods' conclusions out of forecaster workspaces.
- Record project, engine, runtime, SDK, connector and resolved model versions; configuration alone is not execution proof.
- Verify head and both-hand poses, controller actions, task resets, phase events and the requested observation mode.
- Freeze the case plan, permitted inputs and output definitions. Population agents receive counterbalance context; individual agents receive assigned order.
- Independently capture each execution; identical case IDs do not permit screenshot reuse.
- Keep practice/main/questionnaire/break phases and the three clocks separate.
- Run synthetic contract checks before any real participant-data predictions. These are software checks, not a required human pilot study.
- Return every scheduled job and a separate attempt/usage ledger. Save the first complete valid forecast.
- Fail visibly if requirements cannot be met; never silently substitute another runtime or observation mode.

To isolate agent design, hold the runtime and observation fixed. To evaluate runtime fidelity, create a separate frozen plan with the agent otherwise unchanged. Historical comparisons require their own explicit provenance and analysis design; this version does not silently relabel old forecasts as fresh jobs.
