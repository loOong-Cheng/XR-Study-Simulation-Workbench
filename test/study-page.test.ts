// Editing the Study & variables page (tester round, 2026-11-30): what the page and server say when
// the study is changed. Human data that no longer fits is found before freezing (G16); what every
// agent reads of the study gets the outcome-blind check (G17); the brief that went out of date is
// named (G18); planned contrasts of another study are named (G20); a campaign records whether its
// study was approved (R2); and a session records the model that answered (G21).
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { cp, mkdir, readFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { AgentProtocol, HumanData, Study } from "../src/core/types.js";
import { contrastsWithoutConfigurations, humanFitProblems, validateAgents } from "../src/core/validation.js";
import { agentVisibleTexts, studyTextWarnings } from "../src/core/fairness.js";
import { answeringModel, sessionReport, UsageMeter } from "../src/executor/runner.js";

const read = async <T>(path: string) => JSON.parse(await readFile(path, "utf8")) as T;
const suite5 = resolve("examples/haptic-buttons");

async function tempWorkspace(from: string) {
  const name = `__test-study-page-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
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
const post = async (path: string, body: Record<string, unknown>) => {
  const { handlePost } = await import("../src/routes.js");
  let out: any;
  assert.ok(await handlePost(path, body, (v) => (out = v)), path);
  return out;
};

test("human data that no longer fits the study is named before freezing, by measure and kind, never by value", async () => {
  const study = await read<Study>(join(suite5, "study.json"));
  const human = await read<HumanData>(join(suite5, "human.json"));
  assert.deepEqual(humanFitProblems(study, human), [], "the suite's own data fits");

  // A 1–7 rating typed as 1–3 (G16): found here, not after every session in the analyzer.
  const narrow = structuredClone(study);
  narrow.outcomes.find((o) => o.id === "confidence")!.range = [1, 3];
  const [msg, ...rest] = humanFitProblems(narrow, human);
  assert.equal(rest.length, 0);
  assert.match(msg, /^Press confidence: human\.json has values outside its range 1–3\./);
  // No value, participant or design is named: only the measure and the range typed here.
  const said = msg.replace("1–3", "");
  assert.doesNotMatch(said, /\d/);
  assert.ok(!study.participants.some((p) => said.includes(p.id)));

  // Times declared as a count: not whole numbers.
  const count = structuredClone(study);
  count.outcomes.find((o) => o.id === "completion-time")!.scale = "count";
  count.outcomes.find((o) => o.id === "completion-time")!.aggregation = "arithmetic";
  assert.match(humanFitProblems(count, human).join(" "), /Completion time per sequence: human\.json has values that are not whole numbers/);

  // Another study's human data (suite 6 into suite 5): its ID and people who are not in this study.
  const other = await read<HumanData>(resolve("examples/haptic-buttons-between/human.json"));
  const foreign = humanFitProblems(study, other).join(" ");
  assert.match(foreign, /human\.json belongs to study "synthetic-haptic-buttons-between"/);
  assert.match(foreign, /human\.json has data of \d+ people who are not among this study's 18 participants/);
  assert.doesNotMatch(humanFitProblems(study, { ...human, measurements: [...human.measurements, human.measurements[0]] }).join(" "), /\d+\.\d/, "no value");
  assert.match(humanFitProblems(study, { ...human, measurements: [...human.measurements, human.measurements[0]] }).join(" "), /1 duplicate record/);
});

test("planned contrasts that name configurations the study does not have are named, with where they are written", async () => {
  const study = await read<Study>(join(suite5, "study.json"));
  const agents = await read<AgentProtocol[]>(join(suite5, "agents.json"));
  const withContrast = structuredClone(study);
  withContrast.analysis.contrasts = [{ id: "keyboard-vs-text", baseline: agents[0].id, candidate: "uses-the-keyboard-app", domain: "objective" }];
  assert.deepEqual(contrastsWithoutConfigurations(withContrast, agents), [{ id: "keyboard-vs-text", baseline: agents[0].id, candidate: "uses-the-keyboard-app", missing: ["uses-the-keyboard-app"] }]);
  assert.throws(
    () => validateAgents(withContrast, agents),
    (e: Error) => /"keyboard-vs-text" \(uses-the-keyboard-app vs [^)]+\) names "uses-the-keyboard-app"/.test(e.message) && /study\.json \(analysis → contrasts\)/.test(e.message) && !/Every contrast must refer/.test(e.message),
  );
});

test("what every agent reads of the study: judging design labels and stated results are flagged, questions and scale words are not", async () => {
  const study = await read<Study>(join(suite5, "study.json"));
  assert.deepEqual(studyTextWarnings(study), [], "the suite's own texts are neutral");
  // Every text the prompt's task carries is checked.
  const where = agentVisibleTexts(study).map((x) => x.where);
  for (const w of ["The research question", "The label of design pulse", "The label of measure confidence", "The unit of measure confidence"]) assert.ok(where.includes(w), w);

  const s = structuredClone(study);
  s.agentTitle = "A study where the pulse was preferred";
  s.conditions.find((c) => c.id === "pulse")!.label = "Patterned pulse (the best one)";
  s.researchQuestion = "Does the kind of press feedback change completion time and errors? Participant P01 preferred the pulse.";
  const w = studyTextWarnings(s);
  assert.match(w[0], /^The title agents see says "preferred"; the label of design pulse \("Patterned pulse \(the best one\)"\) says "best"\./);
  assert.ok(w.some((x) => /^The research question states how a measure or design turns out: "Participant P01 preferred the pulse\."/.test(x)), w.join("\n"));
  assert.ok(!w.some((x) => x.includes("Does the kind of press feedback")), "a question is not a result");
  // A measure's unit may say "best": it describes the scale.
  const r = structuredClone(study);
  r.outcomes.find((o) => o.id === "preference")!.unit = "rank; 1 = best";
  assert.deepEqual(studyTextWarnings(r), []);
});

test("Study page checks (website): an edit is checked before saving; save names the brief that went out of date; freeze asks about data that no longer fits and records the approval", async () => {
  const { readWorkspace } = await import("../src/workspace.js");
  const { campaignSummaries, deleteCampaign } = await import("../src/history.js");
  const a = await tempWorkspace(suite5);
  try {
    const ws = await readWorkspace(a.id);
    const human = await read<HumanData>(join(a.dir, "human.json"));
    // Saved as it is: nothing to say.
    assert.deepEqual(await post("/api/workspace/study-check", { id: a.id, study: ws.study }), { text: [], human: [] });

    // Edited, not saved: a participant ID in the research question, a human design mean in the title agents see, a narrow range.
    const vals = human.measurements.filter((m) => m.outcomeId === "confidence" && m.conditionId === "buzz").map((m) => m.value!);
    const mean = (vals.reduce((x, y) => x + y, 0) / vals.length).toFixed(2);
    const edited = structuredClone(ws.study);
    edited.researchQuestion += " Participant P01 was fastest.";
    edited.agentTitle = `Mid-air buttons (confidence ${mean})`;
    edited.outcomes.find((o) => o.id === "confidence")!.range = [1, 3];
    const checks = await post("/api/workspace/study-check", { id: a.id, study: edited });
    assert.ok(checks.text.some((t: string) => /^Outcome-blind check: The research question names 1 participant ID\./.test(t)), checks.text.join("\n"));
    const title = checks.text.find((t: string) => t.startsWith("Outcome-blind check: The title agents see"));
    assert.match(title, /has 1 number equal to a human design mean \(to two decimals\)\. .* Which numbers match is not shown/);
    assert.ok(!checks.text.some((t: string) => t.includes(mean)), "the check never says the mean back");
    assert.deepEqual(checks.human, ["Press confidence: human.json has values outside its range 1–3. Check the measure's scale, mean and range here, or the data."]);
    // A study that is not valid yet gets no checks, only the reason.
    const invalid = await post("/api/workspace/study-check", { id: a.id, study: { ...edited, title: "" } });
    assert.deepEqual([invalid.text, invalid.human], [[], []]);
    assert.match(invalid.problem, /title/i);

    // Saving a renamed design and a removed measure names what the brief still says (G18); the brief stays as it is.
    const brief = await readFile(join(a.dir, "agent-brief.md"), "utf8");
    const renamed = structuredClone(ws.study);
    const pulse = renamed.conditions.find((c) => c.id === "pulse")!;
    const oldLabel = pulse.label;
    pulse.label = `${oldLabel} (rhythm)`;
    const presence = renamed.outcomes.find((o) => o.id === "presence")!;
    renamed.outcomes = renamed.outcomes.filter((o) => o.id !== "presence");
    if (!renamed.outcomes.some((o) => o.family === presence.family)) delete renamed.analysis.familyWeights[presence.family];
    const agents = ws.agents!.map((x) => ({ ...x, ...(x.targets ? { targets: x.targets.filter((t) => t !== "presence") } : {}), ...(x.inputs ? { inputs: x.inputs.filter((t) => t !== "presence") } : {}) }));
    for (const x of agents) {
      if (x.targets && !x.targets.length) delete x.targets;
      if (x.inputs && !x.inputs.length) delete x.inputs;
    }
    assert.ok(brief.includes(oldLabel) && /Presence/.test(brief), "the suite's brief names both");
    const saved = await post("/api/workspace/save", { id: a.id, study: renamed, agents });
    assert.equal(saved.saved, true);
    assert.equal(saved.briefNotes.length, 1);
    assert.match(saved.briefNotes[0], new RegExp(`still says "${oldLabel}" for the design now called "${oldLabel} \\(rhythm\\)"`));
    assert.match(saved.briefNotes[0], /still names "Presence", which is no longer a measure of the study/);
    assert.equal(await readFile(join(a.dir, "agent-brief.md"), "utf8"), brief, "the brief is not changed");
    // Saving again without label changes: nothing more to say.
    assert.deepEqual((await post("/api/workspace/save", { id: a.id, study: renamed, agents })).briefNotes, []);

    // Freeze: the check names data that does not fit the saved study; freezing records the approval state.
    const narrow = structuredClone(renamed);
    narrow.outcomes.find((o) => o.id === "confidence")!.range = [1, 3];
    await post("/api/workspace/save", { id: a.id, study: narrow, agents });
    const check = await post("/api/workspace/freeze", { id: a.id, repetitions: 1, check: true });
    assert.deepEqual(check.human, ["Press confidence: human.json has values outside its range 1–3. Check the measure's scale, mean and range here, or the data."]);
    await post("/api/workspace/save", { id: a.id, study: renamed, agents });
    assert.deepEqual((await post("/api/workspace/freeze", { id: a.id, repetitions: 1, check: true })).human, []);

    const first = await post("/api/workspace/freeze", { id: a.id, repetitions: 1, label: "not approved" });
    await post("/api/workspace/approve", { id: a.id, note: "checked" });
    const second = await post("/api/workspace/freeze", { id: a.id, repetitions: 1, label: "approved" });
    const changed = structuredClone(renamed);
    changed.title = `${changed.title} (edited)`;
    await post("/api/workspace/save", { id: a.id, study: changed, agents });
    const third = await post("/api/workspace/freeze", { id: a.id, repetitions: 1, label: "changed since approval" });
    const states = Object.fromEntries((await campaignSummaries(a.id)).map((c) => [c.id, c.approval]));
    assert.equal(states[first.campaignId]?.state, "not-approved");
    assert.equal(states[second.campaignId]?.state, "approved");
    assert.equal(states[second.campaignId]?.note, "checked");
    assert.equal(states[third.campaignId]?.state, "changed-since-approval");
    assert.ok(states[third.campaignId]?.approvedAt);
    // Deleting a campaign removes its record with its label.
    await deleteCampaign(a.id, first.campaignId);
    const records = await read<Record<string, unknown>>(join(a.dir, "campaign-approvals.json"));
    assert.deepEqual(Object.keys(records).sort(), [second.campaignId, third.campaignId].sort());
  } finally {
    await removeDir(a.dir);
  }
});

test("a session records the model that answered: a gateway or proxy that substitutes another model is named, and its price is not counted", () => {
  // The same model (also dated or provider-prefixed IDs), Claude Code's own messages, no init line.
  assert.deepEqual(answeringModel("claude-opus-5-5", ["claude-opus-5-5"]), { model: "claude-opus-5-5", note: null });
  assert.deepEqual(answeringModel("claude-opus-5-5", ["claude-opus-5-5-20261101"]), { model: "claude-opus-5-5", note: null });
  assert.deepEqual(answeringModel("claude-opus-5-5", ["us.anthropic.claude-opus-5-5-v1:0"]), { model: "claude-opus-5-5", note: null });
  assert.deepEqual(answeringModel("claude-opus-5-5", ["<synthetic>"]), { model: "claude-opus-5-5", note: null });
  assert.deepEqual(answeringModel("claude-opus-5-5", []), { model: "claude-opus-5-5", note: null });
  assert.deepEqual(answeringModel("", ["qwen/qwen3-vl-8b"]), { model: "qwen/qwen3-vl-8b", note: null });
  // A local model behind a proxy that answers with its own name (G21).
  const sub = answeringModel("claude-opus-5-5", ["qwen/qwen3-vl-8b"]);
  assert.equal(sub.model, "qwen/qwen3-vl-8b");
  assert.match(sub.note!, /Claude Code asked for claude-opus-5-5, but the API answered as qwen\/qwen3-vl-8b/);
  // A name inside the other is not the same model: Opus 5 answering for Opus 5.5 is a substitution.
  assert.match(answeringModel("claude-opus-5-5", ["claude-opus-5"]).note ?? "", /answered as claude-opus-5\./);
  assert.ok(answeringModel("claude-sonnet-5", ["claude-sonnet-5-5"]).note);
  // Other forms of the same name are the same model.
  for (const [asked, said] of [
    ["claude-opus-5-5[1m]", "claude-opus-5-5"],
    ["claude-opus-5-5", "claude-opus-5-5@20261101"],
    ["claude-opus-5-5", "anthropic/claude-opus-5-5"],
    ["claude-opus-5-5", "global.anthropic.claude-opus-5-5-20261101-v1:0"],
    ["qwen/qwen3-vl-8b", "qwen3-vl-8b"],
  ])
    assert.equal(answeringModel(asked, [said]).note, null, `${asked} answered as ${said}`);

  // The meter takes the model from message_start and from assistant messages that used tokens.
  const meter = new UsageMeter();
  meter.add({ type: "stream_event", event: { type: "message_start", message: { id: "m1", model: "qwen/qwen3-vl-8b", usage: { input_tokens: 900, output_tokens: 1 } } } });
  meter.add({ type: "assistant", message: { id: "m1", model: "qwen/qwen3-vl-8b", usage: { input_tokens: 900, output_tokens: 40 } } });
  meter.add({ type: "assistant", message: { id: "m2", model: "<synthetic>", usage: { input_tokens: 0, output_tokens: 0 } } });
  assert.deepEqual(meter.answeredModels, ["qwen/qwen3-vl-8b"]);

  // Claude Code priced the model it asked for: with a substituted model, that cost is unknown, kept apart.
  const result = { total_cost_usd: 0.09, num_turns: 3, usage: { input_tokens: 900, output_tokens: 40 }, modelUsage: { "claude-opus-5-5": { costUSD: 0.09 } } };
  const asked = sessionReport([result], "", true);
  assert.deepEqual([asked.costUsd, asked.unpriced], [0.09, []]);
  const answered = sessionReport([result], "", true, "qwen/qwen3-vl-8b");
  assert.deepEqual([answered.costUsd, answered.fallbackCostUsd, answered.unpriced], [null, 0.09, ["qwen/qwen3-vl-8b"]]);
});
