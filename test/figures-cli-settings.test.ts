// Figures, the CLI, Settings, Continue and Create study (tester round, 2026-12-03): names in
// figures wrap and are never cut (G32); agents-draft drafts what the study folder can run (G36);
// Settings names the field it refuses and refuses programs that cannot start (G35); a model arm
// with the configuration's own model is refused (G33); the website and campaign-analyze both leave
// out, with a note, a comparison of a configuration the campaign lacks (G34); the Continue preview
// names what is dropped and rerun and calls only simulated sessions "only simulated" (G38); folder
// names keep accented letters (G39); log axes tick at round values and violins stop at the data (G40).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { AgentProtocol, Comparison, Study } from "../src/core/types.js";
import { agentVsHumanPlot, agreementPlot, correlationPlot, humanPlot, labelLines, logTicks, trajectoryPlot, wrapWords } from "../src/web/plots.js";
import { proposeAgents } from "../src/core/planner.js";
import { validateAgents } from "../src/core/validation.js";
import { campaignFromStudy, conditionModel, continueCampaign } from "../src/core/campaign.js";
import { comparisonsInCampaign } from "../src/core/campaign-study.js";

const read = async <T>(path: string) => JSON.parse(await readFile(path, "utf8")) as T;
const suite5 = resolve("examples/haptic-buttons");
const scratch = () => mkdtemp(join(tmpdir(), "xr-g32-"));
const removeDir = (dir: string) => rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 });
async function tempWorkspace(from: string) {
  const name = `__test-figures-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const dir = resolve("private/studies", name);
  await mkdir(dir, { recursive: true });
  for (const f of ["study.json", "agents.json", "human.json", "comparisons.json", "workspace.json", "agent-brief.md"])
    if (existsSync(join(from, f))) await cp(join(from, f), join(dir, f));
  const manifest = existsSync(join(from, "workspace.json")) ? JSON.parse(await readFile(join(from, "workspace.json"), "utf8")) : {};
  for (const rel of Object.values<string>(manifest.sources ?? {}))
    if (existsSync(join(from, rel)) && !existsSync(join(dir, rel))) await cp(join(from, rel), join(dir, rel), { recursive: true });
  return { id: `private/studies/${name}`, dir };
}
const post = async (path: string, body: Record<string, unknown>) => {
  const { handlePost } = await import("../src/routes.js");
  let out: any;
  assert.ok(await handlePost(path, body, (v) => (out = v)), path);
  return out;
};
async function until(ok: () => boolean, what: string, ms = 60_000) {
  const end = Date.now() + ms;
  while (!ok()) {
    assert.ok(Date.now() < end, `timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

// ---------- figures ----------
const stats = (values: number[]) => {
  const s = [...values].sort((a, b) => a - b);
  const q = (p: number) => s[Math.floor(p * (s.length - 1))];
  return { n: s.length, mean: s.reduce((a, b) => a + b, 0) / s.length, median: q(0.5), q1: q(0.25), q3: q(0.75), whiskerLow: s[0], whiskerHigh: s[s.length - 1] };
};
const group = (id: string, label: string, values: number[], extra: { simulated?: boolean } = {}) => ({ id, label, level: "individual", values, units: values.map((_, i) => `p${i}`), stats: stats(values), ...extra });
/** Two names that read the same once cut, as suite 5's individual configurations did. */
const names = ["Participant background + practice movement (individual)", "Participant background + measured task data (individual)"];
/** The text of an SVG, element by element. */
const shown = (svg: string) => [...svg.matchAll(/<text[^>]*>([^<]*)/g)].map((m) => m[1]).join(" ");
const values = [0.42, 0.55, 0.61, 0.48, 0.7, 0.66, 0.52, 0.58];

test("figures: configuration and design names wrap over lines, never cut; two names that start alike stay apart", () => {
  assert.deepEqual(wrapWords("Participant background + practice movement (individual)", 16), ["Participant", "background +", "practice", "movement", "(individual)"]);
  assert.deepEqual(wrapWords("abcdefghijklmnopqrstuvwxyz", 10), ["abcdefghij", "klmnopqrst", "uvwxyz"]);
  assert.deepEqual(labelLines("Text + participant background (simulated)", 30), ["Text + participant background", "(simulated)"]);
  const order = ["a", "b", "c"];
  const groups = [group("a", names[0], values), group("b", names[1], values), group("c", "Text only (simulated)", values, { simulated: true })];
  const figures = {
    agreement: agreementPlot({ groups, brackets: [], chance: 0.5, yLabel: "Agreement (%)" }, "Agreement", order),
    "agent-vs-human": agentVsHumanPlot(
      {
        outcome: { label: "Completion time", unit: "s", scale: "continuous" },
        logScale: false,
        designs: ["Visual feedback only, with a long design name", "Patterned pulse"].map((label, i) => ({ conditionId: `d${i}`, label, groups: [group("human", "Human participants", values), ...groups] })),
        discrepancies: [],
      },
      "Agent vs human",
      order,
    ),
    correlation: correlationPlot({ series: groups.map((g) => ({ id: g.id, label: g.label, simulated: !!g.simulated, points: [{ human: 0, agent: 1 }], pearson: 0.5, spearman: 0.4 })) }, "Correlation", order),
    participants: trajectoryPlot(
      { configs: groups.map((g) => ({ id: g.id, label: g.label, simulated: !!g.simulated })), participants: [{ id: "p01", values: [0.5, 0.6, 0.7] }], means: [0.5, 0.6, 0.7], spearman: [[1, 0.2, 0.1], [0.2, 1, 0.3], [0.1, 0.3, 1]] },
      "Participants",
    ),
    human: humanPlot({ outcome: { label: "Completion time", unit: "s", scale: "continuous" }, logScale: false, groups: [group("d0", "Visual feedback only, with a long design name", values)], brackets: [], note: "A note that is longer than one line of the figure: ".repeat(4) + "the end." }, "Human"),
  };
  for (const [kind, svg] of Object.entries(figures)) {
    assert.ok(!svg.includes("…"), `${kind}: nothing is cut`);
    if (kind !== "human") {
      for (const name of [...names, "Text only (simulated)"]) assert.ok(shown(svg).includes(name), `${kind}: ${name}`);
      // Every line of a name fits between its neighbours (a 16-character line is about 100 px at 11 px).
      assert.ok(shown(svg).split(" ").every((w) => w.length <= 36), kind);
    }
  }
  assert.ok(shown(figures["agent-vs-human"]).includes("Visual feedback only, with a long design name"));
  assert.ok(shown(figures.human).includes("Visual feedback only, with a long design name"));
  assert.ok(shown(figures.human).includes("the end."), "the whole note");
  // The heatmap of the Participants view has the whole names as row names.
  assert.equal(shown(figures.participants).split(names[0]).length - 1, 2, "under its column and beside its row");
});

test("figures: log axes tick at round values; a violin never reaches past the lowest or highest value", () => {
  const round = (t: number) => [1, 1.5, 2, 3, 5, 7].some((m) => Math.abs(t / 10 ** Math.floor(Math.log10(t) + 1e-12) - m) < 1e-9);
  for (const [lo, hi] of [[3.4, 21], [0.85 * 3.5, 1.15 * 18], [120, 9000], [0.004, 0.9], [2.1, 2.9]]) {
    const ticks = logTicks(lo, hi);
    assert.ok(ticks.length >= 3, `${lo}–${hi}: ${ticks}`);
    assert.ok(ticks.every((t) => t >= lo * (1 - 1e-9) && t <= hi * (1 + 1e-9)), `${lo}–${hi}: ${ticks}`);
    if (hi / lo > 2) assert.ok(ticks.every(round), `${lo}–${hi}: ${ticks}`);
  }
  const svg = agentVsHumanPlot(
    { outcome: { label: "Time", unit: "s", scale: "continuous" }, logScale: true, designs: [{ conditionId: "d", label: "D", groups: [group("human", "Humans", [3.5, 5, 6, 8, 12, 18])] }], discrepancies: [] },
    "Log",
    [],
  );
  assert.ok(!/>(3\.98|6\.31|15\.8)</.test(svg), "no tick at a round power of ten");
  // Ranks 1–3: the violin's outline stays between the whisker ends (the lowest and highest rank).
  const ranks = [1, 1, 1, 2, 2, 3, 3, 3, 2, 1];
  const h = humanPlot({ outcome: { label: "Rank", unit: "rank", scale: "rank" }, logScale: false, groups: [group("d", "D", ranks)], brackets: [], note: "" }, "Ranks");
  const violin = h.match(/<path d="M([^"]+)Z" fill="[^"]+" fill-opacity/)!;
  const ys = violin[1].split("L").map((p) => Number(p.split(",")[1]));
  // The whisker follows the violin (the y axis, drawn before it, is a vertical line too).
  const [, y1, y2] = h.slice(violin.index).match(/<line x1="([\d.]+)" x2="\1" y1="([\d.]+)" y2="([\d.]+)"/)!.slice(1).map(Number);
  assert.ok(Math.min(...ys) >= Math.min(y1, y2) - 0.1 && Math.max(...ys) <= Math.max(y1, y2) + 0.1, `${Math.min(...ys)}–${Math.max(...ys)} within ${y1}–${y2}`);
});

// ---------- agents-draft and templates ----------
test("templates fit the study's sources: no project, no app, participants at individual level", async () => {
  const study = await read<Study>(join(suite5, "study.json"));
  const t = await proposeAgents(study);
  assert.deepEqual(t.map((a) => a.id), ["text-only", "app-only", "reads-evidence", "knows-participant", "uses-app-people"]);
  const evidence = t.find((a) => a.id === "reads-evidence")!;
  assert.equal(evidence.label, "Text + your evidence");
  assert.deepEqual(evidence.tools, ["read-evidence"]);
  for (const id of ["knows-participant", "uses-app-people"]) assert.equal(t.find((a) => a.id === id)!.level, "individual", id);
  assert.ok(!t.find((a) => a.id === "uses-app-people")!.tools.includes("read-files"), "nothing to read without a project");
  validateAgents(study, t);
  // A between-subjects study forecasts groups: no movement recordings, no individual level.
  const between = await read<Study>(resolve("examples/haptic-buttons-between/study.json"));
  const b = (await proposeAgents(between)).find((a) => a.id === "knows-participant")!;
  assert.equal(b.level, undefined);
  validateAgents(between, await proposeAgents(between));
  // A study with a project keeps "Reads the project + your evidence" and "Uses the app".
  const gq = await proposeAgents(await read<Study>(resolve("examples/graphics-quality/study.json")));
  assert.equal(gq.find((a) => a.id === "reads-evidence")!.label, "Reads the project + your evidence");
  assert.ok(gq.some((a) => a.id === "uses-app"));
});

test("agents-draft: leaves out the app without one in workspace.json, and its draft passes study-check", async () => {
  const dir = await scratch();
  try {
    const cli = (...args: string[]) => spawnSync(process.execPath, ["dist/cli.js", ...args], { encoding: "utf8", env: { ...process.env, XR_STUDY_SETTINGS: join(dir, "settings.json") } });
    for (const [suite, drafted] of [
      ["haptic-buttons", ["text-only", "reads-evidence", "knows-participant"]],
      ["graphics-quality", ["text-only", "reads-project", "app-only", "uses-app", "reads-evidence", "knows-participant", "uses-app-people"]],
    ] as const) {
      const out = join(dir, `${suite}.json`);
      const r = cli("agents-draft", `examples/${suite}/study.json`, out);
      assert.equal(r.status, 0, r.stderr);
      assert.deepEqual((await read<AgentProtocol[]>(out)).map((a) => a.id), drafted);
      if (suite === "haptic-buttons") assert.match(r.stdout, /Left out: app-only \(uses the app, but workspace\.json declares no WebXR app/);
      const check = cli("study-check", `examples/${suite}/study.json`, "--agents", out);
      assert.equal(check.status, 0, check.stdout.split("## Problems")[1] ?? check.stderr);
    }
    // Planned contrasts of an earlier agents.json do not stop the draft; they are named.
    const r = cli("agents-draft", "examples/text-entry/study.json", join(dir, "te.json"));
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /planned contrasts name knows-cohort, knows-participant-evidence/);
  } finally {
    await removeDir(dir);
  }
});

// ---------- Settings ----------
test("Settings: each refusal names its field; changed programs must start here; unknown capabilities are said", async () => {
  const { defaultSettings, readSettings, settingsNotes, writeSettings } = await import("../src/settings.js");
  const { runtimeStatus } = await import("../src/executor/runtimes.js");
  const dir = await scratch();
  const before = process.env.XR_STUDY_SETTINGS;
  process.env.XR_STUDY_SETTINGS = join(dir, "settings.json");
  try {
    const d = defaultSettings();
    await assert.rejects(writeSettings({ ...d, assistant: { kind: "claude-code", model: " " } }), /Enter the assistant's model/);
    await assert.rejects(writeSettings({ ...d, runtimes: { ...d.runtimes, webxr: { maxParallel: 0 } } }), /webxr sessions at the same time: use a whole number of 1 or more/);
    await assert.rejects(writeSettings({ ...d, runtimes: { ...d.runtimes, unity: { timeoutMinutes: -5 } } }), /unity time limit per session: use 1 minute or more/);
    // The Settings page: a changed command or Chrome path must exist (a path) or be on PATH (a name).
    const nowhere = join(dir, "nowhere", "python.exe");
    await assert.rejects(writeSettings({ ...d, runtimes: { ...d.runtimes, unity: { command: nowhere } } }, { checkPrograms: true }), /unity command: .* does not exist on this machine/);
    await assert.rejects(writeSettings({ ...d, runtimes: { ...d.runtimes, unity: { command: "no-such-program-xr" } } }, { checkPrograms: true }), /no program called no-such-program-xr was found on this machine's PATH/);
    await assert.rejects(writeSettings({ ...d, chromePath: join(dir, "chrome.exe") }, { checkPrograms: true }), /Chrome path: .* does not exist on this machine/);
    await writeSettings({ ...d, runtimes: { ...d.runtimes, unity: { command: process.execPath, args: ["bridge.js"] } } }, { checkPrograms: true });
    // Unchanged values are not checked again (saving another field still works), and the card says the program is gone.
    await writeSettings({ ...d, runtimes: { ...d.runtimes, unity: { command: nowhere } } });
    await writeSettings({ ...(await readSettings()), concurrency: 2 }, { checkPrograms: true });
    const card = runtimeStatus("unity", await readSettings(), {});
    assert.equal(card.available, false);
    assert.match(card.message, /was not found on this machine\. Fix it in Settings → Runtimes \(unity command\)/);
    // A capability name nothing uses is said, not refused.
    const notes = settingsNotes({ ...d, runtimes: { unity: { capabilities: ["screenshot", "flying"] } } });
    assert.equal(notes.length, 1);
    assert.match(notes[0], /^unity capabilities: "flying" is not among the names the workbench knows/);
    assert.deepEqual(settingsNotes(d), []);
  } finally {
    if (before === undefined) delete process.env.XR_STUDY_SETTINGS;
    else process.env.XR_STUDY_SETTINGS = before;
    await removeDir(dir);
  }
});

// ---------- Continue ----------
test("continue: a model arm with the configuration's own model is refused; another effort is a model arm", async () => {
  const study = await read<Study>(join(suite5, "study.json"));
  const agents = validateAgents(study, await read<AgentProtocol[]>(join(suite5, "agents.json")));
  const c = campaignFromStudy(study, agents, 1, "arm-same-model", "2026-12-03T10:00:00.000Z");
  const own = conditionModel(c, "text-only");
  assert.throws(() => continueCampaign(c, { cloneConditions: [{ from: "text-only", id: "text-only-same", model: { ...own } }] }), /"Text only" already runs claude-opus-5-5: a copy with the same model would compare the model with itself/);
  // "high" and "effort=high" are the same effort.
  const high = continueCampaign(c, { cloneConditions: [{ from: "text-only", id: "text-only-high", model: { ...own, reasoning: "high" } }] });
  assert.throws(() => continueCampaign(high, { cloneConditions: [{ from: "text-only-high", id: "text-only-high-2", model: { ...own, reasoning: "effort=high" } }] }), /compare the model with itself/);
});

test("comparisons of a configuration the campaign lacks: left out with a note, on the website and in campaign-analyze alike", async () => {
  const { Executor, closeExecutor } = await import("../src/executor/runner.js");
  const { readWorkspace, saveCampaign, runDir, workspaceDir } = await import("../src/workspace.js");
  const cfg = await scratch();
  const before = process.env.XR_STUDY_SETTINGS;
  process.env.XR_STUDY_SETTINGS = join(cfg, "settings.json");
  await writeFile(join(cfg, "settings.json"), "{}");
  const a = await tempWorkspace(suite5);
  try {
    const ws = await readWorkspace(a.id);
    const kept = ["text-only", "cohort-background", "knows-participant", "knows-participant-and-task-data"];
    const c = campaignFromStudy(ws.study, ws.agents!.filter((x) => kept.includes(x.id)), 1, `drop-${Math.random().toString(36).slice(2, 8)}`, new Date(Date.now() - 1000).toISOString());
    await saveCampaign(a.id, c);
    const ex = await Executor.open(a.id, c.id);
    await ex.start("simulate");
    await until(() => (ex.snapshot().counts.done ?? 0) === c.jobs.length, "every simulated session");
    closeExecutor(a.id, c.id);

    // Continue preview: a dropped configuration and a rerun one are named; with simulated runs kept, a rerun is not "only simulated".
    const changes = { dropConditions: ["knows-participant-and-task-data"], rerunConditions: ["text-only"] };
    const keptSim = await post("/api/workspace/continue", { id: a.id, campaignId: c.id, changes, keepSimulated: true, preview: true });
    assert.deepEqual(keptSim.dropped, [{ id: "knows-participant-and-task-data", label: "Participant background + measured task data (individual)", sessions: 18 }]);
    assert.deepEqual(keptSim.rerun.map((r: { id: string }) => r.id), ["text-only"]);
    assert.equal(keptSim.simulated.runAgain, 0);
    const fresh = await post("/api/workspace/continue", { id: a.id, campaignId: c.id, changes, preview: true });
    assert.equal(fresh.simulated.byCondition["text-only"].runAgain, 0, "run again because of Rerun");
    assert.equal(fresh.simulated.byCondition["knows-participant"].runAgain, 18, "run again because only simulated");

    // The continuation drops a configuration that a saved comparison names.
    const made = await post("/api/workspace/continue", { id: a.id, campaignId: c.id, changes: { dropConditions: ["knows-participant-and-task-data"] }, keepSimulated: true });
    const comparisons: Comparison[] = [
      { candidate: "cohort-background", baseline: "text-only", domain: "objective" },
      { candidate: "knows-participant-and-task-data", baseline: "knows-participant", domain: "subjective" },
    ];
    const child = (await import("../src/workspace.js")).readCampaign;
    const next = await child(a.id, made.campaignId);
    const rule = comparisonsInCampaign(next, comparisons);
    assert.deepEqual(rule.usable, [comparisons[0]]);
    assert.match(rule.note!, /^Left out 1 saved comparison\(s\) whose configurations are not in this campaign: knows-participant-and-task-data − knows-participant \(subjective\): knows-participant-and-task-data was dropped by a continuation\. The Holm family covers the remaining 1\.$/);
    // The website…
    const site = await post("/api/workspace/analyze", { id: a.id, campaignId: made.campaignId, comparisons });
    assert.ok(site.notes.includes(rule.note), "the website's note");
    assert.equal(site.contrasts.length, 1);
    // …and the CLI give the same analysis, where the CLI used to refuse it (every run is reused from the parent).
    const file = join(cfg, "comparisons.json");
    await writeFile(file, JSON.stringify(comparisons));
    const out = join(cfg, "report");
    const campaignFile = join(workspaceDir(a.id), "campaigns", made.campaignId, "campaign.json");
    const r = spawnSync(process.execPath, ["dist/cli.js", "campaign-analyze", campaignFile, join(a.dir, "human.json"), out, join(runDir(a.id, c.id), "results"), "--comparisons", file], { encoding: "utf8", env: process.env });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /Note: Left out 1 saved comparison\(s\)/);
    const report = await read<{ notes: string[]; contrasts: unknown[] }>(join(out, "report.json"));
    assert.ok(report.notes.includes(rule.note!));
    assert.equal(report.contrasts.length, 1);
    // Other mistakes in comparisons.json are still refused.
    await writeFile(file, JSON.stringify([{ candidate: "text-only", baseline: "text-only", domain: "objective" }]));
    const bad = spawnSync(process.execPath, ["dist/cli.js", "campaign-analyze", campaignFile, join(a.dir, "human.json"), join(cfg, "report2"), join(runDir(a.id, c.id), "results"), "--comparisons", file], { encoding: "utf8" });
    assert.notEqual(bad.status, 0);
    assert.match(bad.stderr, /candidate and baseline are the same configuration/);
  } finally {
    if (before === undefined) delete process.env.XR_STUDY_SETTINGS;
    else process.env.XR_STUDY_SETTINGS = before;
    await removeDir(a.dir);
    await removeDir(cfg);
  }
});

// ---------- Create study ----------
test("Create study: accented letters keep their base letter, and a changed name is said", async () => {
  const { createStudy, studyFolderName } = await import("../src/workspace.js");
  assert.equal(studyFolderName("Übung-zz"), "ubung-zz");
  assert.equal(studyFolderName("Straße Café"), "strasse-cafe");
  assert.equal(studyFolderName("Øresund æble"), "oresund-aeble");
  assert.equal(studyFolderName("zz-test-日本語-two"), "zz-test-two");
  assert.equal(studyFolderName("../x"), "x");
  assert.equal(studyFolderName("a/b"), "a-b");
  assert.equal(studyFolderName("日本語"), "");
  await assert.rejects(createStudy("日本語"), /"日本語" has no letters a folder name keeps \(a–z, digits, dashes\)/);
  await assert.rejects(createStudy("  "), /Give the study folder a name/);
  // A changed name is said on creating; an existing folder reached from another spelling says which folder it is.
  const tag = Math.random().toString(36).slice(2, 8);
  const name = `zz-g39-${tag}`;
  try {
    const made = await createStudy(`Zz-G39-${tag}-Übung`);
    assert.equal(made.id, `private/studies/${name}-ubung`);
    assert.equal(made.note, `Created private/studies/${name}-ubung ("Zz-G39-${tag}-Übung" becomes "${name}-ubung": folder names keep only a–z, digits and dashes).`);
    assert.equal((await createStudy(`${name}-plain`)).note, undefined, "a name kept as typed needs no word");
    await assert.rejects(createStudy(`${name}-ubung-日本語`), (e: Error) => e.message.startsWith(`A study folder "${name}-ubung" already exists ("${name}-ubung-日本語" becomes "${name}-ubung"`));
  } finally {
    await removeDir(resolve("private/studies", `${name}-ubung`));
    await removeDir(resolve("private/studies", `${name}-plain`));
  }
});
