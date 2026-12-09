// Study sources for the researcher: read what agents get, manage evidence documents, add participant
// information, and check evidence for outcome leaks. Human results are never returned from here;
// the leak check only reports how many numbers match.
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { HumanData, Study } from "./core/types.js";
import { humanFitProblems, measurementValue, requireThat } from "./core/validation.js";
// The study and its sources only: knowledge stays readable while saved configurations disagree with the study.
import { readHuman, readSourceText, readStudyFolder as readWorkspace, sourceLocation, studyWriteTarget, type WorkspaceManifest } from "./workspace.js";
import { backgroundText, columnGaps, idColumn, measureNamedFieldProblem, outcomeNamed, parseCsv, participantProblems, participantProblemsText, PARTICIPANT_KINDS, plural, strangerNote, strangers, tableEncodingNotes, toCsv } from "./participant-knowledge.js";
import { agentFileList, ReadRefused } from "./runtimes/guard.js";
import { decodeText, encodingNote, windowsUnusableName } from "./files.js";
import { draftKnowledge } from "./assistant.js";
import { extractProposal } from "./core/proposal.js";
import { agentVisibleTexts, predictionSentences, researchQuestionWarning, standInWarnings, studyTextWarnings } from "./core/fairness.js";
import type { AgentProtocol } from "./core/types.js";
import { checkNewConfigurations, validateAgents, validateStudy } from "./core/validation.js";

const READABLE = ["brief", "project", "evidence"];
const sha = (x: string | Buffer) => createHash("sha256").update(x).digest("hex");

/** Where a source lives, only if it is a readable kind, mapped, and allowed by sourceLocation (the agents' rule). */
async function sourcePath(id: string, sourceId: string) {
  const ws = await readWorkspace(id);
  const src = ws.study.sources.find((s) => s.id === sourceId);
  requireThat(src && READABLE.includes(src.kind), "Only the brief, project and evidence sources can be shown here.");
  const where = sourceLocation(ws.dir, src!.kind, ws.manifest.sources?.[sourceId]);
  requireThat(where.path, `Source '${sourceId}' ${where.problem}.`);
  return { ws, src: src!, path: where.path!, rel: ws.manifest.sources![sourceId] };
}
/**
 * The source as plain text: a file's content (up to 2 MB, decoded as agents get it, with a note
 * first when it was not UTF-8) or a folder's file list (as agents see it).
 */
export async function sourceText(id: string, sourceId: string): Promise<string> {
  const { ws, src, path, rel } = await sourcePath(id, sourceId);
  if ((await stat(path)).isDirectory()) return `${src.label} (${rel}): folder with these files\n\n${(await agentFileList(path)).join("\n")}\n`;
  let read: Awaited<ReturnType<typeof readSourceText>>;
  try {
    read = await readSourceText(ws.dir, path, { maxBytes: 2_000_000, name: basename(rel) });
  } catch (e) {
    if (e instanceof ReadRefused) throw new Error(e.reason === "too-large" ? "This file is too large to show here." : `Source '${sourceId}' ${e.problem}.`);
    throw e;
  }
  return read.note ? `(${read.note})\n\n${read.text}` : read.text;
}
/** A source file for a preview (see readSourceText), or why it is not shown (null for a folder). */
export async function previewFile(dir: string, path: string | null, rel: string | null) {
  if (!path || (await stat(path).catch(() => null))?.isDirectory()) return { file: null, problem: null };
  try {
    return { file: await readSourceText(dir, path, { name: basename(rel ?? path) }), problem: null };
  } catch (e) {
    if (e instanceof ReadRefused) return { file: null, problem: e.problem };
    throw e;
  }
}

/** Numbers in a text with at least two decimals (e.g. 3.42), as written. */
const decimals = (text: string) => new Set(text.match(/-?\d+\.\d{2,}/g) ?? []);
/**
 * Outcome-blind check for an evidence text: participant IDs it names, and how many of its numbers
 * equal a human design mean (rounded to 2 decimals). Only counts are returned from the human data.
 * `predictions` are the text's own sentences that state predictions about measured outcomes (a
 * heuristic, fairness.ts → predictionSentences), for the researcher to confirm they were written
 * without the results; they never come from the human data.
 */
export async function leakCheck(id: string, study: Study, text: string) {
  return leakCheckWith(await readHuman(id), study, text);
}
/** The human design means, rounded to two decimals (for the outcome-blind check; never shown). */
function humanMeans(study: Study, human: HumanData | null): Set<string> {
  if (!human || !Array.isArray(human.measurements)) return new Set();
  // Every value counts, also those outside a range being edited (a range typed too narrow would hide them).
  const open = { ...study, outcomes: study.outcomes.map(({ range: _range, ...o }) => o) };
  const groups = new Map<string, number[]>();
  for (const m of human.measurements) {
    try {
      const v = measurementValue(open, m);
      const k = `${m.outcomeId}|${m.conditionId}`;
      groups.set(k, [...(groups.get(k) ?? []), v]);
    } catch {
      // malformed reference rows are reported elsewhere
    }
  }
  return new Set([...groups.values()].map((v) => (v.reduce((s, x) => s + x, 0) / v.length).toFixed(2)));
}
const namedIds = (study: Study, text: string) => study.participants.map((p) => p.id).filter((p) => new RegExp(`\\b${p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(text));
/** leakCheck with the human data already read (null when the study has none). */
export function leakCheckWith(human: HumanData | null, study: Study, text: string, means = humanMeans(study, human)) {
  let matches = 0;
  if (human) for (const n of decimals(text)) if (means.has(Number(n).toFixed(2))) matches++;
  return { participantIds: namedIds(study, text).length, humanMeanMatches: matches, checkedAgainstHuman: !!human, predictions: predictionSentences(study, text) };
}
/**
 * The checks of the study itself that the Study page shows while it is edited, saved or not:
 * - `text`: the outcome-blind check of what every agent reads of the study (the title agents see,
 *   the research question, labels, units and descriptions): participant IDs and numbers equal to a
 *   human design mean, in counts; judging design labels and stated results (fairness.ts); and the
 *   research question's words about agents.
 * - `human`: whether human.json fits the study (validation.ts → humanFitProblems): measures,
 *   designs and counts only, never a value, so the results stay hidden.
 */
export async function studyChecks(id: string, study: Study): Promise<{ text: string[]; human: string[] }> {
  const human = await readHuman(id).catch(() => null);
  const means = humanMeans(study, human);
  const text: string[] = [];
  const rq = researchQuestionWarning(study);
  if (rq) text.push(rq);
  for (const { where, text: t } of agentVisibleTexts(study)) {
    const c = leakCheckWith(human, study, t, means);
    const parts = [c.participantIds ? `names ${c.participantIds} participant ID${c.participantIds === 1 ? "" : "s"}` : "", c.humanMeanMatches ? `has ${c.humanMeanMatches} number${c.humanMeanMatches === 1 ? "" : "s"} equal to a human design mean (to two decimals)` : ""].filter(Boolean);
    if (parts.length) text.push(`Outcome-blind check: ${where} ${parts.join(" and ")}. ${where.startsWith("The name of knowledge") ? "Every configuration that gets it reads it word for word" : "Every agent reads it word for word"}; remove ${parts.length > 1 ? "them" : "it"}.${c.humanMeanMatches ? " Which numbers match is not shown, so you do not see the results either." : ""}`);
  }
  text.push(...studyTextWarnings(study));
  return { text, human: human ? humanFitProblems(study, human) : [] };
}

/** Words that name a measured result in a column name (with a design's ID: "seconds_pulse"). */
const RESULT_WORDS = /^(times?|seconds|secs?|ms|durations?|errors?|mistakes?|accuracy|correct|wrong|rating|ratings|score|scores|rank|ranked|ranking|preference|preferred|prefers|choice|chosen|presses|wpm|speed)$/i;
/** Words that say a column holds a choice among designs ("ranked_first", "preferred", "favourite"). */
const CHOICE_WORDS = /(prefer|favou?rite|choice|chosen|choose|rank|best|worst|winner)/i;
/**
 * Columns of a participant table (background) that hold the study's own results, as far as the
 * table shows it: a column whose values equal each person's human values of a measure (or of an
 * item of one) in a design, or the person's mean over designs, to two decimals for most people; a
 * column named after a design and a result ("seconds_pulse"); a column that names a design for most
 * people and says it is a choice ("ranked_first", "preferred_design"). Every agent that gets such a
 * column (and every population configuration, as cohort means) reads the results as background.
 * `fields`: only these columns (what agents get); all columns otherwise. Says which column and which
 * measure and design it matches, never a value.
 */
export function resultColumns(study: Study, human: HumanData | null, csv: string, fields?: string[]): { column: string; why: string }[] {
  const table = parseCsv(csv);
  const idCol = idColumn(table.head);
  if (idCol < 0) return [];
  const people = new Set(study.participants.map((p) => p.id));
  const rows = new Map(table.rows.filter((r) => people.has(r[idCol]?.trim())).map((r) => [r[idCol].trim(), r]));
  const columns = table.head.map((name, i) => ({ name, i })).filter((c) => c.i !== idCol && (!fields || fields.includes(c.name)));
  // Each person's human values: per measure (and item) and design, and their mean over designs.
  const values = new Map<string, Map<string, number>>();
  const put = (key: string, person: string, v: number) => {
    if (!Number.isFinite(v)) return;
    if (!values.has(key)) values.set(key, new Map());
    values.get(key)!.set(person, v);
  };
  if (human && Array.isArray(human.measurements)) {
    const open = { ...study, outcomes: study.outcomes.map(({ range: _range, ...o }) => o) };
    const sums = new Map<string, Map<string, number[]>>();
    const add = (key: string, person: string, v: number) => {
      if (!sums.has(key)) sums.set(key, new Map());
      sums.get(key)!.set(person, [...(sums.get(key)!.get(person) ?? []), v]);
    };
    for (const m of human.measurements) {
      if (!m?.participantId || !rows.has(m.participantId)) continue;
      const o = study.outcomes.find((x) => x.id === m.outcomeId);
      if (!o) continue;
      try {
        const v = measurementValue(open, m);
        put(`${o.label}|in design ${m.conditionId}`, m.participantId, v);
        add(`${o.label}|averaged over the designs`, m.participantId, v);
      } catch {
        // malformed records are reported by the human-data check
      }
      for (const [item, v] of Object.entries(m.components ?? {})) {
        put(`${o.label} item ${item}|in design ${m.conditionId}`, m.participantId, v);
        add(`${o.label} item ${item}|averaged over the designs`, m.participantId, v);
      }
    }
    for (const [key, byPerson] of sums) for (const [person, vs] of byPerson) put(key, person, vs.reduce((a, b) => a + b, 0) / vs.length);
  }
  const designIds = study.conditions.map((c) => c.id.toLowerCase());
  const designNames = new Set(study.conditions.flatMap((c) => [c.id.toLowerCase(), c.label.toLowerCase()]));
  const out: { column: string; why: string }[] = [];
  for (const c of columns) {
    const cells = [...rows].map(([person, r]) => [person, (r[c.i] ?? "").trim()] as const).filter(([, v]) => v !== "");
    const why: string[] = [];
    // Values: equal to two decimals for most people (at least 3), and not one value for everyone.
    const numbers = cells.map(([person, v]) => [person, Number(v)] as const).filter(([, v]) => Number.isFinite(v));
    if (numbers.length >= 3 && numbers.length >= 0.8 * cells.length && new Set(numbers.map(([, v]) => v)).size > 1)
      for (const [key, byPerson] of values) {
        const pairs = numbers.filter(([person]) => byPerson.has(person));
        if (pairs.length < 3) continue;
        const same = pairs.filter(([person, v]) => Math.abs(v - byPerson.get(person)!) < 0.005 + 1e-9).length;
        if (same >= 3 && same >= 0.6 * pairs.length) {
          const [measure, where] = key.split("|");
          why.push(`its values equal the human ${measure} ${where} for ${same} of ${pairs.length} people`);
          break;
        }
      }
    // Name: a design's ID and a word for a result ("seconds_pulse", "pulse_errors").
    const words = c.name.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
    const design = designIds.find((d) => d.length >= 3 && words.includes(d));
    const result = words.find((w) => RESULT_WORDS.test(w));
    if (design && result) why.push(`its name joins a design (${design}) and a result ("${result}")`);
    // A choice of design per person.
    const named = cells.filter(([, v]) => designNames.has(v.toLowerCase())).length;
    if (CHOICE_WORDS.test(c.name) && cells.length >= 3 && named >= 0.6 * cells.length) why.push(`it names a design for ${named} of ${cells.length} people: which design a person chose, preferred or ranked is a result`);
    if (why.length) out.push({ column: c.name, why: why.join("; ") });
  }
  return out;
}
/**
 * The outcome-blind checks of the knowledge the configurations get, in words, for the Freeze page:
 * the study brief and general knowledge (participant IDs and numbers equal to a human design mean,
 * as counts; sentences that state predictions, as a count) and participant background (columns that
 * look like the study's results). Sources no configuration gets are left out.
 */
export async function knowledgeChecks(id: string, agents: AgentProtocol[]): Promise<string[]> {
  const ws = await readWorkspace(id);
  const human = await readHuman(id).catch(() => null);
  const used = new Set(agents.flatMap((a) => a.sourceIds));
  const out: string[] = [];
  for (const src of ws.study.sources.filter((s) => used.has(s.id))) {
    const rel = ws.manifest.sources?.[src.id];
    if (typeof rel !== "string") continue;
    const where = sourceLocation(ws.dir, src.kind, rel);
    if (!where.path || !existsSync(where.path) || (await stat(where.path)).isDirectory()) continue;
    if (src.kind === "brief" || src.kind === "evidence") {
      const { file } = await previewFile(ws.dir, where.path, rel);
      if (!file) continue;
      const c = leakCheckWith(human, ws.study, file.text);
      const parts = [
        c.participantIds ? `names ${c.participantIds} participant ID${c.participantIds === 1 ? "" : "s"}` : "",
        c.humanMeanMatches ? `has ${c.humanMeanMatches} number${c.humanMeanMatches === 1 ? "" : "s"} equal to a human design mean` : "",
        c.predictions.length ? `states ${c.predictions.length} prediction${c.predictions.length === 1 ? "" : "s"} about measured outcomes (confirm it was written without the results)` : "",
      ].filter(Boolean);
      if (parts.length) out.push(`${src.kind === "brief" ? "The study brief" : `Knowledge "${src.label}"`} ${parts.join("; ")}. See Evidence & knowledge.`);
    } else if (src.kind === "demographics") {
      const text = decodeText(await readFile(where.path)).text;
      out.push(...safely(() => resultColumnsText(src.label, resultColumns(ws.study, human, text, src.fields ?? [])), [] as string[]));
    }
  }
  return out;
}
/** resultColumns in words, one sentence per column (for notices). */
export const resultColumnsText = (label: string, found: { column: string; why: string }[]) =>
  found.map((f) => `${label}: "${f.column}" looks like the study's results (${f.why}). Results are never participant knowledge: leave the column out (Fields), or check the file.`);

/** Evidence sources of a study with preview, origin, hash, who gets them, and the outcome-blind check. */
export async function evidenceOverview(id: string, agents: { id: string; label: string; sourceIds: string[] }[]) {
  const ws = await readWorkspace(id);
  const out = [];
  for (const src of ws.study.sources.filter((s) => s.kind === "evidence")) {
    const rel = ws.manifest.sources?.[src.id] ?? null;
    // The same rule as for agents: only a file inside the study folder is previewed.
    const where = rel ? sourceLocation(ws.dir, src.kind, rel) : null;
    const path = where?.path ?? null;
    // Read as checked (never a file swapped in after the check) and decoded as agents get it.
    const { file: read, problem } = await previewFile(ws.dir, path, rel);
    const file = read?.bytes ?? null;
    const text = read?.text ?? "";
    out.push({
      id: src.id,
      label: src.label,
      description: src.description,
      path: rel,
      problem: where?.problem ?? problem,
      exists: !!file,
      bytes: file?.length ?? 0,
      sha256: file ? sha(file) : null,
      preview: text.slice(0, 6000),
      truncated: text.length > 6000,
      notes: read?.note ?? "",
      configs: agents.filter((a) => a.sourceIds.includes(src.id)).map((a) => a.id),
      check: file ? await leakCheck(id, ws.study, text) : null,
    });
  }
  return out;
}

async function saveManifest(dir: string, manifest: WorkspaceManifest) {
  await writeFile(join(dir, "workspace.json"), JSON.stringify(manifest, null, 2) + "\n");
}

/**
 * Participant-specific knowledge of a study (background and movement recordings): file, fields,
 * completeness, and what agents get. Background is shown as population and individual
 * configurations receive it; movement recordings show only their completeness and columns,
 * since they were measured during the study, and warnings where their fields could stand in for a
 * measure a configuration that gets them predicts (fairness.ts → standInWarnings).
 */
export async function participantKnowledgeOverview(id: string, agents: AgentProtocol[]) {
  const ws = await readWorkspace(id);
  const human = await readHuman(id).catch(() => null);
  const out = [];
  for (const src of ws.study.sources.filter((s) => (PARTICIPANT_KINDS as readonly string[]).includes(s.kind))) {
    const rel = ws.manifest.sources?.[src.id] ?? null;
    const path = rel ? (sourceLocation(ws.dir, src.kind, rel).path ?? null) : null;
    const exists = !!path && existsSync(path);
    const problems = exists ? participantProblems(ws.study, src.kind, path!, src.fields ?? [], src.phases) : [];
    const isFile = exists && !(await stat(path!)).isDirectory();
    // Read as agents get it: also a table Excel saved as Windows-1252 or UTF-16 (the notes say so).
    const bytes = isFile ? await readFile(path!) : null;
    const text = bytes ? decodeText(bytes).text : "";
    const example = ws.study.participants[0]?.id ?? null;
    const people = ws.study.participants.map((p) => p.id);
    out.push({
      id: src.id,
      label: src.label,
      kind: src.kind,
      description: src.description,
      fields: src.fields ?? [],
      phases: src.phases ?? null,
      path: rel,
      exists,
      sha256: bytes ? sha(bytes) : null,
      participants: ws.study.participants.length,
      problems,
      columns: src.kind === "demographics" && isFile ? participantColumns(ws.study, text).columns : [],
      population: src.kind === "demographics" && isFile && !problems.length ? backgroundText(text, src.fields ?? [], undefined, people) : null,
      individual: src.kind === "demographics" && isFile && !problems.length && example ? { participantId: example, text: backgroundText(text, src.fields ?? [], example) } : null,
      // Rows of people outside the study are never delivered or counted; say which.
      notes: [exists ? tableEncodingNotes(path!) : "", isFile ? strangerNote(strangers(ws.study, text)) : ""].filter(Boolean).join(" "),
      configs: agents.filter((a) => a.sourceIds.includes(src.id)).map((a) => a.id),
      warnings: [
        ...safely(() => standInWarnings(ws.study, agents, src.id), [] as string[]),
        // Background columns that hold the study's results (the fields agents get).
        ...(src.kind === "demographics" && isFile ? safely(() => resultColumnsText(src.label, resultColumns(ws.study, human, text, src.fields ?? [])), [] as string[]) : []),
      ],
    });
  }
  return out;
}
/** A check that must not break a page while the saved configurations disagree with the study. */
function safely<T>(f: () => T, fallback: T): T {
  try {
    return f();
  } catch {
    return fallback;
  }
}

/**
 * A short ID from a name, cut at a word boundary (at most 40 characters). It names files too
 * (data/<id>.csv), so a name Windows keeps for devices (con, aux, nul, com1 …) gets a suffix.
 */
const slug = (text: string) => {
  const full = text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  const id = full.length <= 40 ? full || "knowledge" : full.slice(0, 41).replace(/-[^-]*$/, "") || full.slice(0, 40);
  return windowsUnusableName(id) ? `${id}-source` : id;
};
/** Files a write must never replace: every mapped source's file, and any file already in the study folder. */
const taken = (ws: { dir: string; manifest: WorkspaceManifest }, rel: string) =>
  Object.values(ws.manifest.sources ?? {}).includes(rel) || existsSync(join(ws.dir, rel));
/** A source ID not used yet in this study, whose files (data/<id>.csv, evidence/<id>.md) do not exist yet either. */
function freshId(ws: { dir: string; study: { sources: { id: string }[] }; manifest: WorkspaceManifest }, base: string) {
  let id = /^[a-z]/.test(slug(base)) ? slug(base) : `k-${slug(base)}`,
    n = 2;
  const first = id;
  while (ws.study.sources.some((x) => x.id === id) || ws.manifest.sources?.[id] || taken(ws, `data/${id}.csv`) || taken(ws, `evidence/${id}.md`)) id = `${first}-${n++}`;
  return id;
}
/**
 * The path itself if it is free, else the same name with -2, -3 … (a kept file of a deleted source
 * is never overwritten; a name Windows cannot use, such as data/con.csv, is never chosen).
 */
function freePath(ws: { dir: string; manifest: WorkspaceManifest }, rel: string, also: Set<string>) {
  const m = /^(.*?)(\.[a-z0-9]+)$/i.exec(rel) ?? [rel, rel, ""];
  let path = rel,
    n = 2;
  while (taken(ws, path) || also.has(path) || windowsUnusableName(basename(path))) path = `${m[1]}-${n++}${m[2]}`;
  return path;
}

/** Columns that may become fields (outcome-named ones are left out, and the notes say so). */
function participantColumns(study: Parameters<typeof columnGaps>[0], csv: string, notes = "") {
  const all = columnGaps(study, csv);
  const results = outcomeNamed(study, all.map((c) => c.name));
  return {
    columns: all.filter((c) => !results.includes(c.name)),
    notes: [notes, results.length ? `Left out ${results.join(", ")}: named like ${plural(results.length, "a measure", "measures")}, and results are never participant knowledge.` : "", strangerNote(strangers(study, csv))].filter(Boolean).join(" "),
  };
}
/** A participant table as comma-separated text without columns named like a measure (unchanged if a quote is never closed). */
function withoutOutcomeColumns(study: Parameters<typeof columnGaps>[0], text: string) {
  const table = parseCsv(text);
  if (table.openQuoteLine !== null) return text;
  const keep = table.head.map((h, i) => (outcomeNamed(study, [h]).length ? -1 : i)).filter((i) => i >= 0);
  return toCsv(keep.map((i) => table.head[i]), table.rows.map((r) => keep.map((i) => r[i] ?? "")));
}
/**
 * A reviewed-before-saving draft of new knowledge from an uploaded file. A table with this
 * study's participant IDs is participant-specific knowledge and is taken as it is (exact values);
 * every other file (a paper, notes, a model description) is read by the assistant, which decides
 * whether it is general or participant-specific and drafts it. If the assistant cannot be reached,
 * the extracted text is offered as the draft.
 */
export async function knowledgeDraft(id: string, name: string, data: Buffer) {
  const ws = await readWorkspace(id);
  const people = new Set(ws.study.participants.map((p) => p.id));
  const base = basename(name).replace(/\.[a-z0-9]+$/i, "");
  if (/\.(csv|tsv)$/i.test(name)) {
    // Excel on Windows saves "CSV" as Windows-1252 and "Unicode text" as UTF-16; the draft is saved as UTF-8.
    const decoded = decodeText(data);
    const text = decoded.text;
    const readAs = encodingNote(basename(name), decoded.encoding);
    // Semicolon- and tab-separated files (as spreadsheet programs often save them) are read and kept comma-separated.
    const table = parseCsv(text, /\.tsv$/i.test(name) ? "\t" : undefined);
    const { head, rows } = table;
    const csv = table.openQuoteLine === null ? toCsv(head, rows) : text;
    const idCol = idColumn(head);
    const matched = idCol >= 0 ? rows.filter((r) => people.has(r[idCol]?.trim())).length : 0;
    // A table with an ID column is about people: if none of them is in this study, say so instead of drafting it.
    const ids = idCol >= 0 ? [...new Set(rows.map((r) => r[idCol]?.trim()).filter(Boolean))] : [];
    const some = (xs: string[]) => `${xs.slice(0, 5).join(", ")}${xs.length > 5 ? " \u2026" : ""}`;
    requireThat(
      !ids.length || matched > 0,
      `${basename(name)} has one row per person (column ${head[idCol]}), but none of its IDs (${some(ids)}) is a participant of this study (${some([...people])}). Check the IDs in the file, or the participants on Study & variables.`,
    );
    if (matched > 0) {
      const sourceId = freshId(ws, base);
      const kept = withoutOutcomeColumns(ws.study, csv).trim() + "\n";
      return {
        kind: "participant" as const,
        via: "table" as const,
        sourceId,
        label: base,
        description: `${basename(name)}: information about each participant.`,
        path: `data/${sourceId}.csv`,
        text: kept,
        ...participantColumns(ws.study, csv, readAs),
        problems: participantProblemsText(ws.study, "demographics", csv, []),
        check: null,
        results: resultColumns(ws.study, await readHuman(id).catch(() => null), kept),
      };
    }
  }
  const document = await extractProposal(name, data);
  let draft: Awaited<ReturnType<typeof draftKnowledge>>;
  let via: "assistant" | "raw" = "assistant";
  try {
    draft = await draftKnowledge(document, ws.study);
  } catch (e) {
    via = "raw";
    draft = { kind: "general", label: base, description: `${basename(name)}, as extracted (not drafted).`, evidence: document.text.slice(0, 200_000), csv: null, notes: `The assistant could not draft this (${(e as Error).message.slice(0, 200)}). The extracted text is shown; edit it before adding.` };
  }
  const sourceId = freshId(ws, draft.label || base);
  if (draft.kind === "participant" && draft.csv)
    return {
      kind: "participant" as const,
      via,
      sourceId,
      label: draft.label,
      description: draft.description,
      path: `data/${sourceId}.csv`,
      text: withoutOutcomeColumns(ws.study, draft.csv),
      ...participantColumns(ws.study, draft.csv, draft.notes),
      problems: participantProblemsText(ws.study, "demographics", draft.csv, []),
      check: null,
      results: resultColumns(ws.study, await readHuman(id).catch(() => null), withoutOutcomeColumns(ws.study, draft.csv)),
    };
  return {
    kind: "general" as const,
    via,
    sourceId,
    label: draft.label,
    description: draft.description,
    path: `evidence/${sourceId}.md`,
    text: draft.evidence ?? "",
    columns: null,
    problems: [],
    check: await leakCheck(id, ws.study, draft.evidence ?? ""),
    notes: draft.notes,
  };
}

/**
 * Save knowledge changes in one step: the study and configurations as edited in the workbench
 * (new, renamed or deleted sources, changed fields, which configurations get what), files to write,
 * and sources to unmap. Everything is validated before anything is written; participant-specific
 * knowledge must be complete. Deleted sources keep their files on disk.
 */
export async function saveKnowledge(
  id: string,
  change: { study: unknown; agents: unknown; write?: { sourceId: string; path: string; text: string }[]; unmap?: string[] },
) {
  const ws = await readWorkspace(id);
  const study = validateStudy(change.study);
  const agents = validateAgents(study, change.agents as AgentProtocol[]);
  checkNewConfigurations(study, agents);
  const writes = change.write ?? [];
  const measureField = measureNamedFieldProblem(study);
  requireThat(!measureField, measureField ?? "");
  // Where each write goes: its own mapped file, or a free name (never another source's file, nor a file kept from a deleted source).
  const used = new Set<string>();
  const targets: string[] = [];
  for (const w of writes) {
    const src = study.sources.find((x) => x.id === w.sourceId);
    requireThat(src && ["evidence", "demographics", "trajectory"].includes(src.kind), `Unknown knowledge source ${w.sourceId}.`);
    const mapped = ws.manifest.sources?.[w.sourceId];
    const fresh = /^(evidence|data)\/[a-z0-9][a-z0-9._-]*\.(md|txt|csv)$/.test(w.path);
    requireThat(fresh || mapped === w.path, `Knowledge is written to evidence/ or data/ in the study folder, not to ${w.path}.`);
    const path = mapped === w.path && !used.has(w.path) ? w.path : freePath(ws, w.path, used);
    used.add(path);
    targets.push(path);
    // Symlinks on the way (e.g. a linked evidence/ folder) must not lead out of the study folder.
    studyWriteTarget(ws.dir, path);
    requireThat(typeof w.text === "string" && w.text.length <= 2_000_000, "Knowledge text must be at most 2 MB.");
    if (src!.kind !== "evidence") {
      // Every column counts, not only the declared fields: a file holding results is refused as a whole.
      const results = outcomeNamed(study, parseCsv(w.text).head);
      requireThat(
        !results.length,
        `${src!.label} has ${plural(results.length, "a column", "columns")} named like ${plural(results.length, "a measure", "measures")} (${results.join(", ")}). Results are never participant knowledge: remove ${plural(results.length, "that column", "those columns")} from the file and add it again.`,
      );
      const problems = participantProblemsText(study, src!.kind, w.text, src!.fields ?? [], src!.phases);
      requireThat(!problems.length, `${src!.label} ${problems.join("; ")}. Participant-specific knowledge needs exactly one complete entry per participant: fix the file and add it again.`);
    }
  }
  for (const [i, w] of writes.entries()) {
    const target = studyWriteTarget(ws.dir, targets[i]);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, w.text);
  }
  const sources = { ...(ws.manifest.sources ?? {}) };
  writes.forEach((w, i) => (sources[w.sourceId] = targets[i]));
  for (const u of change.unmap ?? []) if (!study.sources.some((x) => x.id === u)) delete sources[u];
  await saveManifest(ws.dir, { ...ws.manifest, sources });
  await writeFile(join(ws.dir, "study.json"), JSON.stringify(study, null, 2) + "\n");
  await writeFile(join(ws.dir, "agents.json"), JSON.stringify(agents, null, 2) + "\n");
  return { saved: true, written: targets };
}
