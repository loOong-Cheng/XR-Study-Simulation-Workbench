# Instructions for coding agents (Codex, Claude Code and others)

This repository tests how well AI agents forecast the results of a **finished** XR user study. Researchers work with you, a coding agent, in this repository:

- **You** read, draft and write code.
- **The framework** checks, freezes, runs and scores.
- **The local website** is where the researcher reviews and approves, watches runs and looks at results.

The README is two sentences and a short feature list (one sentence or the video per feature) on purpose. Requirements, the example suites and the scope of the analysis are in [docs/overview.md](docs/overview.md).

## Roles: who does what

| You (coding agent) | The framework | The researcher (website) |
| --- | --- | --- |
| Read the protocol or manuscript, research questions, data and XR project | Validates files; checks quotes against the document | Reviews the study and agent configurations as tables, tunes, approves |
| Draft `study.json`, `agents.json`, the human-data converter, `workspace.json`, and a runtime (MCP server) if one is missing | Freezes campaigns; runs agent sessions (headless Claude Code) with only their permitted information; streams progress | Starts, pauses and resumes runs; saves runs as a zip |
| Run commands; explain output plainly | Scores with fixed statistics (rank tests, Holm); compares campaigns | Chooses which configurations to compare; saves figures |
| **Never forecast yourself** | Keeps reference answers out of planning | Decides on new models or setups (continue / rerun) |

## Hard rules

1. **You are not a forecaster.** Never write predictions of human outcomes. Forecasts come only from executor sessions, which receive one job's information.
2. **Reference answers stay hidden while planning.** Never show the researcher human results during planning, and never put them into study sources or agent inputs. The only exception is a measured outcome the researcher explicitly declares as an **input** of a configuration (a dependent variable used as a predictor). The framework attaches those values itself; you do not copy them anywhere.
3. **Freeze before scoring; never tune afterwards.** Methods, measures and weights are fixed before results exist. Changes after seeing scores become a continuation, and you tell the researcher it is post hoc. Comparisons between configurations are chosen at analysis and are labelled as such.
4. **Never edit frozen files** (`campaigns/*/campaign.json`, `runs/*`). Use the executor or `campaign-continue`.
5. **The researcher approves before freezing a real study.**
6. **Real data stays private.** Real studies live in `private/studies/<name>/`, which git ignores. Only invented data goes in `examples/`, marked `"synthetic": true`.
7. **No credentials in files.** Agent sessions use the researcher's own Claude Code login.
8. **Report honestly.** Simulated runs test the pipeline, not prediction quality. Say so whenever you show them.

## New machine: set everything up for the researcher

The researcher copies this folder to a machine and asks you to set it up. Do the whole setup yourself. Their part is only to review in the website, press run, watch and analyze.

1. **Node.js.** Run `node --version`. If it is missing or older than 22.13, install the current LTS, with the researcher's OK:
   - Windows: `winget install OpenJS.NodeJS.LTS`
   - macOS: `brew install node`

   Then open a new shell so PATH updates.
2. **Run `node scripts/setup.mjs --test`.** It does the following:
   - installs dependencies and builds;
   - finds Claude Code (the native `claude.exe` on Windows; npm's `claude.cmd` cannot start sessions), Chrome and a real Python 3 (never the Windows Store stub);
   - writes them into `private/settings.json` (a bridge command `python`/`py` becomes this machine's interpreter);
   - lists the local (stdio) MCP servers Claude Code already knows (not claude.ai connectors or remote servers), and the studies;
   - installs each example suite's starter campaign into a suite that has no campaign yet;
   - on Windows, says when long paths are off or the folder's path is long (engine run files reach about 240 characters);
   - runs the tests.

   Fix every `PROBLEM` line and rerun until it says **Setup complete**. Read the `Note:` lines to the researcher. Do not copy `private/settings.json` from another machine; setup writes this machine's paths.
3. **Engine runtime** (Unreal, Unity, visionOS), only if a study's configurations use the app:
   - **What exists.** An engine MCP the researcher configured may appear in the setup list (`claude mcp get <name>` shows its command), or only in the engine project's own `.mcp.json`. On its own it offers editor tools, not a participant session.
   - **Write a study bridge.** This is a stdio MCP server, in any language, that drives the engine (through its MCP or an endpoint in the project) and offers participant-like tools, following the [bridge contract](docs/runtime-adapters.md#study-bridge-contract). It reports itself with a `runtime` trace event, draws fresh neutral object IDs per design, and answers `tools/list` before connecting to the engine. Start from the tested template `examples/bridge-template/` (Node) and replace its stand-in engine. Put it in the study folder, for example `private/studies/<name>/runtime/`.
   - **Learn how designs load.** Read the study's project: levels, console commands or Blueprint switches.
   - **Test it yourself first.** Open each design, take one screenshot and complete one task. Check that `trace.jsonl` gets `runtime`, `phase`, `case-start`, `observation`, `action` and `case-end` lines.
   - **Configure it in Settings.** Set:
     - the command (`node`, `python`, …);
     - arguments `<bridge path> {jobFile}`;
     - the capabilities it really provides;
     - a short line on how to use its tools.

     Use the website's Settings page, or `private/settings.json`.
4. **Study sources.** Every source in `workspace.json` that a configuration reads (`brief`, `project`, `evidence`, `demographics`) must point at a file or folder on this machine. Participant-specific knowledge (`demographics`, `trajectory`) must also be complete: a row for every participant and no empty allowed field; otherwise the configurations that get it are blocked. Ask the researcher where anything is that you cannot find. Never point a source at human results.
5. **Start the website** with `npm start`. In the Claude desktop app, preview `xr-workbench` from `.claude/launch.json` (it runs `node --run start`). It listens on `http://127.0.0.1:4317`, or on the port in the environment variable `XR_STUDY_PORT` (for example when 4317 is taken or a second checkout runs; setup prints the port it will use). `XR_STUDY_SETTINGS` points at another settings file than `private/settings.json` (several machines sharing one checkout, tests). Give the researcher the link and the next steps:
   1. **Study & variables**, **Agent configurations**: review, then **Approve study and configurations**.
   2. **Freeze & campaigns**.
   3. **Run agents**. For a new runtime or model, select one session and press **Run this session only** before **Start all not run yet**. For a pilot, **Choose sessions to run** selects the first *k* sessions of chosen configurations; only those start.
   4. **Compare agents**, then **Compare with humans** (two analyzer pages; human data alone is shown there too).
6. **Never start real agent sessions yourself** without the researcher's explicit OK. They use the researcher's Claude usage. The website asks before starting.

### Find and stop this workbench's processes

Several workbenches (checkouts, ports) may run on one machine, and every one is a `node` process. **Never stop processes by name** (`node`, `claude`, `chrome`, `python`): that ends other servers and other people's sessions.
- **The server** writes `server.pid` beside its settings file (`private/server.pid`): `{"pid", "port", "url", "root", "startedAt"}` of the server started last in this checkout; it is removed when the server ends. Its process title is `xr-study-sim :<port> <folder>`, as `ps` shows it (cut to the length of the original command line, so the folder may be missing; the file has it). To find the server on a port: `lsof -iTCP:<port> -sTCP:LISTEN` (macOS, Linux) or `netstat -ano | findstr :<port>` (Windows).
- **Stop the server** with Ctrl+C in its terminal, or `kill <pid>` (macOS, Linux): its running sessions are stopped and recorded as interrupted. On Windows, `taskkill /PID <pid> /T /F` ends it with the whole tree; the next start records those sessions.
- **Sessions** are stopped in the website (**Stop**), which ends each session's whole process tree: Claude Code, its MCP servers, Chrome and engine bridges. Each attempt folder's `attempt.json` names the claude process (`pid`) and the workbench that runs it (`server.pid`, `server.instance`); the claude command line names the attempt folder (`--mcp-config <attempt>/mcp.json`), so after a crash the next start stops exactly those processes. Every process of a session also carries the environment variable `XR_STUDY_JOB=<job id>`, and the WebXR runtime's Chrome profile folder in the temporary folder is named after the session: `xr-webxr-<configuration>-<participant>-r<run>-<hash of the job ID>-a<attempt>-…` (the job ID without its campaign part, cut to 32 characters). When Stop ends a session, the workbench removes that attempt's profile. Profiles left by a workbench that was killed are removed when they are a day old, at server start and every six hours.

## "Test this suite and set it up"

When the researcher asks you to test an example suite (or "suite 1–7", 3-a, or 5-w–7-w), follow [Testing with the example suites](docs/testing-with-example-suites.md): you prepare, the researcher runs and analyses.

1. **Machine.** Do "New machine" above (`node scripts/setup.mjs --test`). Setup also installs every suite's **starter campaign** (`examples/<suite>/starter/`, frozen at 1 run per participant), so the researcher can Simulate or Start without freezing. Opening a study with no campaign installs it too, once; a deleted starter is not put back.
2. **Runtime**, only for app configurations:
   - Suite 1 (`examples/ecolar`): C, C-Dem, D, D-Dem and the U-series need an Unreal study bridge (`UNREAL_SETUP.md`; use a lab bridge under `private/studies/<name>/runtime/` if one exists).
   - Suite 2 (`examples/selection`): "Uses the app" needs the Unity project and `runtime/bridge.py`.
   - Suites 3–4 need Chrome; check suite 4 with `node dist/cli.js app-check examples/material-cues`.
   - Suites 5–7 need nothing. Their WebXR versions 5-w, 6-w and 7-w (`examples/<suite>/webxr`) need Chrome; check each with `node dist/cli.js app-check examples/<suite>/webxr`.
   - Suite 3-a (`examples/graphics-quality/apple-vision-pro`) needs a Mac with Xcode and the visionOS simulator runtime: build the app (`node examples/graphics-quality/apple-vision-pro/runtime/build.mjs`), set Settings → Runtimes → visionos (`VISIONOS_SETUP.md`), and check it with `node examples/graphics-quality/apple-vision-pro/runtime/check.mjs`.

   If an engine part is not ready, say which configurations can run now; do not fake a runtime.
3. **Check:** `node dist/cli.js study-check <folder>/study.json --agents <folder>/agents.json --human <folder>/human.json`.
4. **Start the website** and give the link, for example `http://127.0.0.1:4317/?study=examples%2Fgraphics-quality` (with the port of `XR_STUDY_PORT` if set).
5. **Hand over** the guide's "First steps": **Run agents** shows the starter. Use Mode *Simulate* (free), or *Run agents* with one session and **Run this session only**. Then **Compare agents** and **Compare with humans**. Do not freeze or start real sessions yourself.
6. **When something fails,** read the job's folder (`runs/<campaign>/jobs/<job>/a<n>/`: `stream.jsonl`, `trace.jsonl`, `execution-manifest.json`) and the website log. Fix the cause and tell the researcher what changed.
7. **After changing a suite's files,** run `npm run starters` and commit the rebuilt `starter/` files. `npm test` fails while a starter is out of date.

## A study is a folder

```
private/studies/<name>/            (or examples/<name>/ for synthetic studies)
  study.json        designs (independent variable), measures (dependent variables), participants and orders, sources
  agents.json       agent configurations: level, model, runtime, runs, what they get, targets, inputs
  workspace.json    title, where each source lives, and for WebXR apps: {"app": {"serve": "<folder>", "query": "?design={condition}&participant={participant}", "capabilities": [...]}} ({participant} is "population" for population jobs; capabilities and actions: docs/runtime-adapters.md)
  human.json        human reference (one record per participant × design × measure)
  comparisons.json  configurations to test against each other (chosen at analysis)
  campaigns/  runs/ written by the workbench (git-ignored)
  starter/          example suites only, in git: the starter campaign (campaign.json, sources.json, starter.json), installed into campaigns/ once
```

**Where sources may point (enforced; configurations that break it are blocked):**
- Every source in `workspace.json` resolves (symlinks followed) **inside the study folder**. It may not be the study folder itself (`"project": "."`), a folder around it, `human.json`, `campaigns/`, `runs/` or `deleted/`.
- Only a **project** folder may live elsewhere on the machine (an engine project). Write it as an **absolute path** outside this repository, and not a folder that holds a `study.json` or `human.json`. A relative path that leaves the study folder is refused.
- As a second guard, the study MCP server never hands an agent a file named `human.json`, nor anything in a study's `campaigns/`, `runs/` or `deleted/`. A symlink that leads out of the permitted folder is refused too.
- Names are checked as they are on disk, not as written: other letter case, look-alikes the volume folds (`human.jſon`), and on Windows trailing dots or spaces, 8.3 short names (`HUMAN~1.JSO`) and streams (`human.json::$DATA`) cannot reach protected files. The `campaigns/`, `runs/` and `deleted/` of a study kept inside another folder count too, and a file with a second name on disk (a hard link) is never given to agents or written through. The website, the prompt and the MCP server use the same rule (`src/runtimes/guard.ts`), and read a file only after checking the open file itself (`readChecked`), so a file swapped in after the check is never read.

**Study IDs** are exactly `examples/<name>` or `private/studies/<name>`, with the folder's own letter case. Other spellings (`./`, `//`, a trailing `/`) are refused. A study may also sit **one level inside another study** as a variant of it, with the ID `<study ID>/<variant>` (suite 3-a: `examples/graphics-quality/apple-vision-pro`): its own study.json, campaigns and runs, never in the parent's `campaigns/`, `runs/`, `deleted/` or `starter/`. The parent's sources never include it, and agents get neither study's records.

**The website** answers only requests addressed to `localhost`, `127.0.0.1` or `[::1]`. It accepts changes (POST) only from its own page. Runs zips are checked completely before anything is written, and are then written all or nothing (through a staging folder in the study):
- Sizes: at most 2 GB unpacked in total and 500 MB per file.
- Names: no `..`, backslashes, drive letters, absolute names, device names (`CON`, `NUL`…) or parts over 200 characters. Two names that one disk would store as one file (letter case, accents in NFC/NFD, a file and a folder of the same name) are refused on every system, within the zip and against the study.
- Kinds: only the files *Save runs as zip* writes: never an agent working folder (`session/`), `.claude/`, `CLAUDE.md` or `human.json`, in any letter case. Files of attempts without a receipt (in the zip or in the study) are not loaded. Each campaign must be in the folder named after its ID, in lower case, and belong to this study.
- Contents: receipts, events, results and the JSON records of attempt folders must have the types the workbench writes; files a receipt names stay inside the campaign's run folder; a session recorded as completed comes with its result (in the zip or in the study).
- Merging: `receipts.jsonl` and `events.jsonl` gain the lines they lack. A different record for the same session attempt (keys in any order) refuses the zip. While a zip loads, its campaigns are held: their sessions (and those of continuations of them) do not start, and a zip is not loaded into a campaign whose sessions run or wait to run.
- Saving leaves out links, anything that is not a plain file, attempts without a receipt, and files or records loading would refuse (checked the same way, so every saved zip loads); the zip's `manifest.json` counts them, with the reasons. In attempt records, this machine's workbench folder and home folder are written as `<repo>` and `~`.

**Attempts** always start in a fresh, empty folder `jobs/<job>/a<n>/` (never one that exists); only the forecast the study MCP server accepted in that attempt counts. Each starts with a marker, `attempt.json` (start, mode, the claude process, the workbench process), and ends with a receipt, also when stopped. If the workbench is stopped (Ctrl+C) or crashes, running sessions are recorded as **interrupted**; after a crash the next start stops the processes left behind (only those whose command line names the attempt folder) and finishes an attempt whose forecast was already accepted, marked "completed after a workbench restart". **Parallel sessions** and each runtime's sessions-at-a-time are one limit for all campaigns together.

Templates: `examples/graphics-quality/` (WebXR, runnable), `examples/material-cues/` (WebXR app with declared actions), `examples/ecolar/` (Unreal; mixed levels, measured inputs, movement data), `examples/selection/` (Unity app and bridge; participant background), `examples/haptic-buttons/` (background + practice-only movement), `examples/haptic-buttons-between/` (between-subjects), `examples/text-entry/` (forecasts before the study), `examples/haptic-buttons/webxr/` (a WebXR app played with pointer clicks), `examples/text-entry/webxr/` (app actions that appear with a design), `examples/graphics-quality/apple-vision-pro/` (Apple Vision Pro app and a visionOS simulator bridge), `examples/bridge-template/` (a study bridge skeleton). Contracts: `src/core/types.ts`, `docs/data-contract.md`.

## Workflow for a new study

Setup: `npm ci && npm run build`. Commands are `node dist/cli.js <command>`.

1. **Collect inputs.** Ask the researcher for:
   - the protocol, documentation or manuscript;
   - the research questions;
   - the XR project (engine, where it runs);
   - the study data: logs, questionnaires, participant IDs and design orders;
   - the models to test.
2. **Understand the study.**
   1. Create `private/studies/<name>/`.
   2. Run `proposal <doc> <dir>` to extract the text locally.
   3. Complete `reading.json`: eight facts (`title`, `researchQuestion`, `design`, `participantCount`, `conditions`, `task`, `objectiveOutcomes`, `subjectiveOutcomes`), each `{"value", "quote"}` with the quote copied exactly from the document (both empty if it does not say). Then run `proposal-check <doc> reading.json`, which lists every quote it cannot find.
   4. Draft `study.json`. RQs about designs become conditions and measures, and stay in `researchQuestion` (every agent gets it); RQs about agents become configurations, and their text goes to `agentQuestions`, which agents never see. Agents see a neutral title (`agentTitle`, default "An XR user study"), never `title`.

   Alternatively, the researcher can press **Understand study** in the website, which uses the configured assistant.
3. **Draft agent configurations.**
   1. Run `agents-draft study.json agents.json`. It drafts the templates the study folder can run (configurations that play a WebXR app only when workspace.json declares one; participant knowledge at individual level in a within-subjects study) and says what it left out.
   2. For each configuration, set:
      - `level` (`population` or `individual`);
      - `repetitions`: individual = runs per person; population = runs in total. Leave it out to use the default: *runs per participant* chosen at freeze (default 1), and participants × that for population configurations (at most 1,000). Set fewer population runs only when the researcher wants to save usage;
      - `model`: `agents-draft` writes the Settings forecasting model (by default provider `claude-code`, model `claude-opus-5-5`, reasoning `default`); change it where the researcher wants another;
      - `runtime` (`none`, `webxr`, `unreal`, `unity` or `visionos`);
      - `targets`;
      - `inputs`, for measured outcomes used as predictors (needs `predictionTiming: "after-experience"`).
   3. Write `workspace.json` with source locations.
4. **Human data.** Write a converter from the raw data to `human.json` (see `examples/graphics-quality/data/convert_to_human.py`). Then run `study-check study.json --agents agents.json --human human.json` until there are no problems (it exits with 2 while there are). Missing records are listed as a problem; if values were really never measured, tell the researcher (the analyzer leaves them out, never counts them as zero).
5. **Review.** Run `review private/studies/<name>` and give the researcher the link. They check the tables, tune them, save and approve. Afterwards, `study-check` must report **Approved**. Re-read the files, because the researcher may have changed them.
6. **Freeze** in the website (**Freeze & campaigns**), or run `plan` (it uses the `agents.json` next to `study.json` unless `--agents` names another file) + `campaign-from-plan`. Summarise the campaign with `explain <campaign.json>`.
7. **Execute** in the website (**Run agents**):
   - Each job is a fresh headless `claude -p` session with `--tools ""`, a strict MCP config, a study MCP server (permitted files, `submit_forecast`) and the configuration's runtime MCP server.
   - The researcher confirms before real sessions start.
   - **Runtimes:**
     - **WebXR** is built in. The app must expose `window.xrStudy` and declare what it provides in `workspace.json` → `app` (`capabilities`, `actions`, `instructions`); see [the window.xrStudy contract](docs/runtime-adapters.md#the-windowxrstudy-contract) and `examples/graphics-quality/webxr-app/main.js`. Do not give app configurations project files that hold the task's answers (target order, the right object). Before the first real session, run `app-check <study folder>`: it opens each design through the runtime without an agent and reports what would break sessions. Chrome renders in software, so the runtime draws frames only when the agent needs them ([frames on demand](docs/runtime-adapters.md#frames-on-demand)); an app whose logic advances per frame between actions sets `app.idleFps`. By default one WebXR session runs per 4 logical cores (Settings → Runtimes).
     - **Unreal, Unity and visionOS** need a study bridge command in Settings (any language; see the bridge contract). Suite 2 ships one for its Unity app. If a runtime is missing, the executor names it ("Unity MCP runtime is not configured") and lets the other configurations run. Engine runtimes run one session at a time, each with a default time limit of at least 90 minutes (the global job time limit if that is higher; a runtime's own limit in Settings overrides both).
     - If no runtime exists, offer to write one with the same tool shape.
   - **Simulate** produces labelled, invented runs for trying the pipeline. They are never pooled with real runs of the same configuration.
8. **Analyze** in the website (**Compare with humans**, which also shows the human data alone; **Compare agents** needs no human data), or with `campaign-analyze <campaign.json> human.json <dir> <results…> --comparisons comparisons.json`. `<results…>` are the website's per-job folders `runs/<campaign>/results` (or result-bundle files), one for this campaign and one for each earlier campaign whose runs it reuses; it warns when one is missing. The website draws the following, with Holm-adjusted rank-test brackets, and saves them as SVG or PNG:
   - agreement distributions;
   - agent vs human per measure;
   - correlation;
   - population vs individual;
   - participant lines.
9. **Continue or rerun.** Use **Continue / rerun** in the website (new models, model arms, more runs, retries) or `campaign-continue … --receipts …`. Unchanged finished runs are reused. **Rerun failed** in the executor retries failed sessions in the same campaign. Sessions whose forecast was accepted before every required task was finished are **incomplete** (counted apart from done); **Rerun incomplete** runs them again in a new campaign, and the analyzer can leave them out.

## Commands at a glance

| Step | Command |
| --- | --- |
| Website | `npm start` → http://127.0.0.1:4317 (or `XR_STUDY_PORT`), or `review <study-folder> [--port n]`; its routes for scripts: [local API](docs/api.md) |
| Proposal reading | `proposal <doc> <dir>`, `proposal-check <doc> <reading.json>` |
| Draft and check | `agents-draft <study.json> <agents.json>`, `study-check <study.json> [--agents a.json] [--human h.json]`, `app-check <study-folder> [--design d]` (a WebXR app, without an agent), `explain <file>` (a study, agents, human, comparisons, plan, campaign or suite file; agents and human files need `study.json` beside them) |
| Freeze | `plan <study.json> <dir> [--agents a.json]`, `campaign-from-plan <plan.json> <dir>` |
| Score and compare | `campaign-status <campaign.json> [receipts…]`, `campaign-analyze … [--comparisons c.json]`, `campaign-compare` |
| Continue | `campaign-continue <campaign.json> <changes.json> <dir> --receipts …`, `campaign-rerun` |
| Verify | `campaign-verify <campaign.json or folder> [parent.json]` (digest, every file in `manifest.json`, lineage), `npm test` |
| Starters | `npm run starters` rebuilds every example suite's `starter/` from its files; `npm run starters -- --check` only lists out-of-date ones |

`node dist/cli.js` (or `help`) lists every command. Options may come anywhere after the command; output folders and files must be new.

## Example suites

1. **Ecolar (Unreal), `examples/ecolar/`.** A synthetic version of the VR temperature study:
   - the same designs, measures, Williams-square orders and 16 configurations (population A–F with and without demographics; individual U-series with measured inputs and movement);
   - invented participants and data.

   App-free configurations run with Claude Code. App configurations need an Unreal study bridge.
2. **Selection (Unity).** Synthetic: 12 invented participants whose background drives the invented outcomes, 4 population and 2 individual configurations. The Unity study app is in `examples/selection/unity-project/` and its Python bridge in `runtime/bridge.py` (see `UNITY_SETUP.md`); app configurations run once the bridge is set in Settings → Runtimes → unity, otherwise they can only be simulated.
3. **Graphics quality (WebXR).** Synthetic and fully runnable with Claude Code and the built-in WebXR runtime.

   **3-a. Graphics quality on Apple Vision Pro (visionOS), inside suite 3** (`examples/graphics-quality/apple-vision-pro`, a study of its own): suite 3's study (same designs, participants, synthetic data and configurations) with an Apple Vision Pro app (`visionos-app/`, SwiftUI + RealityKit) and a study bridge that plays it in the visionOS simulator (`runtime/bridge.mjs`, with the WebXR runtime's tools). Needs a Mac with Xcode and the visionOS simulator runtime; elsewhere its app configurations can only be simulated.
4. **Material cues (WebXR).** Synthetic: 16 participants, low vs high rendering quality of materials, its own app with search and `identify` actions; background (vision correction, colour vision, design training, VR hours) drives the invented outcomes. Shows app-only vs uses-app.
5. **Haptic buttons.** Synthetic, no app: 18 participants, three feedback types; background (handedness, hand length, tactile sensitivity, gaming, VR experience) and practice-only movement for individual configurations; measured task data as input.
6. **Haptic buttons, between subjects.** Synthetic, no app: 3 groups × 12; group comparisons with independent-samples tests, no rankings, population configurations only.
7. **Mid-air text entry.** Synthetic, no app: 24 participants, four keyboards, forecasts made before the study (no measured inputs); background (typing speed, swipe use, first language, arm length); a second-model arm.

   **5-w, 6-w, 7-w. The same suites with a WebXR app, inside suites 5–7** (`examples/haptic-buttons/webxr`, `examples/haptic-buttons-between/webxr`, `examples/text-entry/webxr`, studies of their own): each suite's study, synthetic data and configurations, with a runnable WebXR app and app configurations. In 5-w the agent clicks a keypad with the pointer. 6-w is the same keypad driven by declared key actions. 7-w has the four keyboards, and the swipe keyboard adds actions at run time. They need Chrome, like suites 3 and 4.

Each suite's `data/generate_synthetic.py` and `convert_to_human.py` regenerate its data exactly (seeded); its README states the invented effects. Each suite's `starter/` holds its starter campaign ([testing with the example suites](docs/testing-with-example-suites.md)).

## Changing the framework

The code lives in these places:
- `src/core/`: contracts, validation, planner, analyzer, campaigns, figure statistics;
- `src/executor/`: runner, runtimes, zip;
- `src/runtimes/`: MCP servers;
- `src/web/`: website, SVG plots;
- `src/routes.ts`, `src/server.ts`: API (every route and body: [docs/api.md](docs/api.md); keep it current when a route changes).

Run `npm test` before and after changes. Do not change the analyzer's statistics or the campaign hashing without new tests and a note in `docs/methodology.md`.
