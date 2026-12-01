// Editing Evidence & knowledge and Agent configurations (tester round, 2026-12-01): results that
// come in as participant background are found (G26); knowledge names get the outcome-blind check
// (G27); a stated result in a brief is flagged, and the Freeze page lists the knowledge checks (G28);
// configurations that are the same, or compared across more than one change, are named (G29);
// names must be given and differ (G22); the observation refusal names what to fix (G31); and an
// approval covers the files the configurations get (R4).
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { AgentProtocol, Comparison, HumanData, Study } from "../src/core/types.js";
import { agentVisibleTexts, predictionSentences, setupWarnings } from "../src/core/fairness.js";
import { validateAgents } from "../src/core/validation.js";

const read = async <T>(path: string) => JSON.parse(await readFile(path, "utf8")) as T;
const suite5 = resolve("examples/haptic-buttons");

async function tempWorkspace(from: string) {
  const name = `__test-knowledge-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const dir = resolve("private/studies", name);
  await mkdir(dir, { recursive: true });
  for (const f of ["study.json", "agents.json", "human.json", "comparisons.json", "workspace.json", "agent-brief.md"])
    if (existsSync(join(from, f))) await cp(join(from, f), join(dir, f));
  const manifest = existsSync(join(from, "workspace.json")) ? JSON.parse(await readFile(join(from, "workspace.json"), "utf8")) : {};
  for (const rel of Object.values<string>(manifest.sources ?? {}))
    if (existsSync(join(from, rel)) && !existsSync(join(dir, rel))) await cp(join(from, rel), join(dir, rel), { recursive: true });
  return { id: `private/studies/${name}`, dir };
}
const removeDir = (dir: string) => rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 });

/** A one-row-per-person table built from suite 5's human data, with one real background column. */
async function summaryOfResults() {
  const study = await read<Study>(join(suite5, "study.json"));
  const human = await read<HumanData>(join(suite5, "human.json"));
  const v = (p: string, o: string, d: string) => human.measurements.find((m) => m.participantId === p && m.outcomeId === o && m.conditionId === d);
  const rows = study.participants.map((p, i) => {
    const time = v(p.id, "completion-time", "pulse")!.value!;
    const mental = ["visual", "buzz", "pulse"].map((d) => v(p.id, "workload", d)!.components!.mental);
    const first = ["visual", "buzz", "pulse"].sort((a, b) => v(p.id, "preference", a)!.value! - v(p.id, "preference", b)!.value!)[0];
    return `${p.id},${time.toFixed(2)},${(mental.reduce((a, b) => a + b, 0) / mental.length).toFixed(2)},${first},${(time * 0.9).toFixed(2)},${i % 3 === 0 ? "yes" : "no"}`;
  });
  return { study, human, csv: `participant,task_time,tlx_mental_avg,ranked_first,pulse_seconds_est,wears_glasses\n${rows.join("\n")}\n` };
}

test("participant tables: columns that hold the study's results are found, by values, name or choice; background is not", async () => {
  const { resultColumns, resultColumnsText } = await import("../src/sources.js");
  const { study, human, csv } = await summaryOfResults();
  const found = resultColumns(study, human, csv);
  assert.deepEqual(found.map((f) => f.column), ["task_time", "tlx_mental_avg", "ranked_first", "pulse_seconds_est"]);
  assert.match(found[0].why, /^its values equal the human Completion time per sequence in design pulse for 18 of 18 people$/);
  assert.match(found[1].why, /Workload \(raw NASA-TLX\) item mental averaged over the designs/);
  assert.match(found[2].why, /names a design for 18 of 18 people/);
  assert.match(found[3].why, /joins a design \(pulse\) and a result \("seconds"\)/);
  // Only the fields agents get.
  assert.deepEqual(resultColumns(study, human, csv, ["wears_glasses", "ranked_first"]).map((f) => f.column), ["ranked_first"]);
  // In words, without any value.
  const text = resultColumnsText("Summary", found).join(" ");
  for (const m of human.measurements.filter((x) => x.outcomeId === "completion-time")) assert.ok(!text.includes(m.value!.toFixed(2)));
  // Every example suite's own participant tables are background only.
  const { listWorkspaces, readWorkspace, readHuman } = await import("../src/workspace.js");
  for (const w of (await listWorkspaces()).filter((x) => x.id.startsWith("examples/"))) {
    const ws = await readWorkspace(w.id);
    for (const s of ws.study.sources.filter((x) => x.kind === "demographics")) {
      const table = await readFile(join(ws.dir, ws.manifest.sources![s.id]), "utf8");
      assert.deepEqual(resultColumns(ws.study, await readHuman(w.id), table), [], `${w.id} ${s.id}`);
    }
  }
});

test("knowledge (website): a table of results is drafted with those columns named, and the Freeze checks list them once a configuration gets them", async () => {
  const { knowledgeDraft, knowledgeChecks, participantKnowledgeOverview } = await import("../src/sources.js");
  const { readWorkspace } = await import("../src/workspace.js");
  const { csv } = await summaryOfResults();
  const a = await tempWorkspace(suite5);
  try {
    const draft = await knowledgeDraft(a.id, "participant-summary.csv", Buffer.from(csv));
    assert.equal(draft.kind, "participant");
    assert.deepEqual((draft as { results: { column: string }[] }).results.map((r) => r.column), ["task_time", "tlx_mental_avg", "ranked_first", "pulse_seconds_est"]);
    // Saved with two of its columns and given to a configuration (as the page would, had they been ticked).
    const study = await read<Study>(join(a.dir, "study.json"));
    const agents = await read<AgentProtocol[]>(join(a.dir, "agents.json"));
    study.sources.push({ id: "summary", label: "Participant summary", kind: "demographics", description: "Exported summary.", fields: ["task_time", "wears_glasses"] });
    agents.find((x) => x.id === "knows-participant")!.sourceIds.push("summary");
    await writeFile(join(a.dir, "data", "summary.csv"), csv);
    const manifest = await read<{ sources: Record<string, string> }>(join(a.dir, "workspace.json"));
    manifest.sources.summary = "data/summary.csv";
    await writeFile(join(a.dir, "workspace.json"), JSON.stringify(manifest));
    await writeFile(join(a.dir, "study.json"), JSON.stringify(study));
    await writeFile(join(a.dir, "agents.json"), JSON.stringify(agents));
    const ws = await readWorkspace(a.id);
    const card = (await participantKnowledgeOverview(a.id, ws.agents!)).find((k) => k.id === "summary")!;
    assert.deepEqual(card.warnings.length, 1);
    assert.match(card.warnings[0], /^Participant summary: "task_time" looks like the study's results \(its values equal the human Completion time per sequence in design pulse/);
    const checks = await knowledgeChecks(a.id, ws.agents!);
    assert.equal(checks.length, 1);
    assert.match(checks[0], /"task_time" looks like the study's results/);

    // The brief: a stated result and a participant ID are counted for the Freeze page.
    await writeFile(join(a.dir, "agent-brief.md"), `${await readFile(join(a.dir, "agent-brief.md"), "utf8")}\nResult: participant P01 preferred the patterned pulse, and the pulse was faster than visual feedback.\n`);
    const briefCheck = (await knowledgeChecks(a.id, ws.agents!)).find((c) => c.startsWith("The study brief"));
    assert.match(briefCheck!, /^The study brief names 1 participant ID; states 1 prediction about measured outcomes/);
  } finally {
    await removeDir(a.dir);
  }
});

test("knowledge names get the outcome-blind check; 'faster than' states a result, a design that 'comes faster' does not", async () => {
  const { studyChecks } = await import("../src/sources.js");
  const study = await read<Study>(join(suite5, "study.json"));
  assert.ok(agentVisibleTexts(study).some((t) => t.where === 'The name of knowledge "evidence"'));
  assert.ok(!agentVisibleTexts(study).some((t) => t.where.includes('"brief"')), "the brief is titled \"Study brief\", not by its name");
  const named = structuredClone(study);
  named.sources.find((s) => s.id === "evidence")!.label = "Evidence that P01 preferred the pulse";
  const checks = await studyChecks("examples/haptic-buttons", named);
  assert.ok(checks.text.some((t) => /^Outcome-blind check: The name of knowledge "evidence" names 1 participant ID\./.test(t)), checks.text.join("\n"));

  assert.deepEqual(predictionSentences(study, "Result: the pulse was faster than visual feedback."), ["Result: the pulse was faster than visual feedback."]);
  const brief = await readFile(join(suite5, "agent-brief.md"), "utf8");
  assert.deepEqual(predictionSentences(study, brief), [], "suite 5's brief describes the pulse's ticks that come faster; that is no result");
});

test("configurations beside each other: duplicates, comparisons across levels or more than one kind of change, a missing brief", async () => {
  const study = await read<Study>(join(suite5, "study.json"));
  const agents = await read<AgentProtocol[]>(join(suite5, "agents.json"));
  const comparisons = await read<Comparison[]>(join(suite5, "comparisons.json"));
  assert.deepEqual(setupWarnings(study, agents, comparisons), [], "the suite's configurations each change one thing");
  // Every example suite as shipped.
  const { listWorkspaces, readWorkspace } = await import("../src/workspace.js");
  for (const w of (await listWorkspaces()).filter((x) => x.id.startsWith("examples/"))) {
    const ws = await readWorkspace(w.id);
    assert.deepEqual(setupWarnings(ws.study, ws.agents ?? [], ws.comparisons), [], w.id);
  }
  const edit = (f: (a: AgentProtocol[]) => void) => {
    const copy = structuredClone(agents);
    f(copy);
    return setupWarnings(study, copy, comparisons);
  };
  const by = (list: AgentProtocol[], id: string) => list.find((a) => a.id === id)!;
  // The evidence deleted: "Text + evidence" is "Text only" under a second name.
  const [dup] = edit((l) => {
    // As Delete on Evidence & knowledge leaves it: the source, its tool and its requirement gone; its tool-call cap stays.
    by(l, "reads-evidence").sourceIds = ["brief"];
    by(l, "reads-evidence").requiredSourceIds = ["brief"];
    by(l, "reads-evidence").tools = [];
  });
  assert.match(dup, /^Text only and Text \+ evidence get exactly the same, predict the same way and use the same model: they are one configuration under 2 names/);
  // A level switched: the saved comparison is skipped by the analyzer.
  assert.match(edit((l) => (by(l, "knows-participant").level = "population")).join(" "), /Participant background \+ practice movement \(individual\) and Text \+ participant background \(individual\) are compared \(comparisons\.json\), but one forecasts the cohort and the other each participant/);
  // The brief unticked from Text only: compared with Text + evidence, two kinds of things differ, and it lacks the brief.
  const noBrief = edit((l) => (by(l, "text-only").sourceIds = []));
  assert.ok(noBrief.some((w) => /^Text \+ evidence and Text only are compared, but they differ in 2 things they get \(the study brief \(only Text \+ evidence\) and general knowledge \(only Text \+ evidence\)\)/.test(w)), noBrief.join("\n"));
  assert.ok(noBrief.some((w) => /^Text only does not get the study brief \(Study brief\), which the other configurations get/.test(w)), noBrief.join("\n"));
});

test("configuration names must be given and differ; the observation refusal names the configuration, both modes and the fix", async () => {
  const { saveWorkspace } = await import("../src/workspace.js");
  const a = await tempWorkspace(suite5);
  try {
    const agents = await read<AgentProtocol[]>(join(a.dir, "agents.json"));
    const with_ = (f: (l: AgentProtocol[]) => void) => {
      const copy = structuredClone(agents);
      f(copy);
      return copy;
    };
    await assert.rejects(saveWorkspace(a.id, { agents: with_((l) => (l[0].label = "  ")) }), /Every configuration needs a name: text-only has none/);
    await assert.rejects(saveWorkspace(a.id, { agents: with_((l) => (l[1].label = ` ${l[0].label.toUpperCase()} `)) }), /Two configurations cannot share a name: text-only and reads-evidence are both called "Text only"/);
    await saveWorkspace(a.id, { agents });
  } finally {
    await removeDir(a.dir);
  }
  const webxr = resolve("examples/haptic-buttons/webxr");
  const study = await read<Study>(join(webxr, "study.json"));
  const apps = await read<AgentProtocol[]>(join(webxr, "agents.json"));
  const app = apps.find((x) => x.tools.includes("xr-interact"))!;
  app.observation = "stereo-pair";
  assert.throws(() => validateAgents(study, apps), new RegExp(`${app.label.replace(/[()+]/g, "\\$&")} \\(${app.id}\\) sees the app as "stereo-pair", but the study's Agent observation is "mono".*Choose the Agent observation on Study & variables`));
});

test("approval covers the files the configurations get: editing the brief after approving is 'changed since approval: the study brief'", async () => {
  const { approve, approvalState, approvalPath } = await import("../src/review.js");
  const { readWorkspace } = await import("../src/workspace.js");
  const a = await tempWorkspace(suite5);
  try {
    const studyPath = join(a.dir, "study.json");
    const ws = await readWorkspace(a.id);
    const approval = await approve(studyPath, ws.study, ws.agents!, "checked");
    assert.deepEqual(Object.keys(approval.sources ?? {}).sort(), ["brief", "demographics", "evidence", "trajectory"]);
    assert.deepEqual(await approvalState(studyPath, ws.study, ws.agents!).then((s) => [s.current, s.changed]), [true, []]);
    await writeFile(join(a.dir, "agent-brief.md"), `${await readFile(join(a.dir, "agent-brief.md"), "utf8")}\nOne more line.\n`);
    assert.deepEqual(await approvalState(studyPath, ws.study, ws.agents!).then((s) => [s.approved, s.current, s.changed]), [true, false, ["the study brief"]]);
    // An approval written before files were recorded is compared on the study and configurations alone.
    const { sources: _sources, ...older } = approval;
    await writeFile(approvalPath(studyPath), JSON.stringify(older));
    assert.equal((await approvalState(studyPath, ws.study, ws.agents!)).current, true);
  } finally {
    await removeDir(a.dir);
  }
});
