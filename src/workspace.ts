// Study workspaces: one folder per study holding everything the planner,
// executor and analyzer need, so work can pause and continue from any step.
//
//   study.json  agents.json  comparisons.json  workspace.json
//   human.json                       (read only by the executor for declared inputs, and the analyzer)
//   campaigns/<campaign-id>/campaign.json
//   campaigns/<campaign-id>/sources.json   (fingerprints of the source files at freeze; beside, never inside, campaign.json)
//   runs/<campaign-id>/{receipts.jsonl, events.jsonl, results/<job>.json, jobs/<job>/…}
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, readdirSync, statSync } from "node:fs";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { AgentProtocol, Comparison, HumanData, ResultBundle, RunResult, Study } from "./core/types.js";
import type { Campaign, CampaignContinuation, CampaignReceipt } from "./core/campaign.js";
import { checkNewConfigurations, requireThat, validateAgents, validateComparisons, validateStudy } from "./core/validation.js";
import { explainComparisons } from "./core/explain.js";
import { measureNamedFieldProblem, PARTICIPANT_KINDS, participantProblems } from "./participant-knowledge.js";
import { agentRefusal, ignoredName, inside, nameKey, readChecked, realPath, windowsAliasProblem, within } from "./runtimes/guard.js";
import { decodeText, encodingNote, readJsonFile, unquotePath, windowsUnusableName } from "./files.js";
import { runtimeFor } from "./executor/runtimes.js";

// dist/workspace.js or .test-build/src/workspace.js: walk up to the folder holding package.json.
export const repoRoot = (() => {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 4 && !existsSync(join(dir, "package.json")); i++) dir = dirname(dir);
  return dir;
})();
const roots = ["examples", join("private", "studies")];

/** Optional workspace.json: how the study is presented and run. */
export interface WorkspaceManifest {
  title?: string;
  suite?: string;
  description?: string;
  /** Folders/files (relative to the workspace) backing each study source ID. */
  sources?: Record<string, string>;
  /**
   * WebXR apps: folder to serve and URL query per design, e.g. "?quality={condition}&study=1";
   * what the app provides (capabilities, actions) and a line for agents on its controls
   * (instructions). See docs/runtime-adapters.md → "The window.xrStudy contract".
   */
  app?: WebXRAppManifest;
}
export interface WebXRAppManifest {
  serve: string;
  query: string;
  /** Capability names the app provides (screenshot is the runtime's own): look, pointer-select, pointer-xy, actions, phase-events, quality-lock. */
  capabilities?: string[];
  /** The app's own task actions, called through the runtime's `act` tool and window.xrStudy.act(name, args). */
  actions?: { name: string; description?: string; params?: Record<string, unknown>; scored?: boolean; safe?: boolean; example?: Record<string, unknown> }[];
  /** How to use the app's controls, shown to agents with the tool descriptions. */
  instructions?: string;
  /** How long a transition may follow an action, in ms (default 3000): the runtime waits this long before it ends a task as unfinished. */
  settleMs?: number;
  /** Animation frames per second between tool calls (default 0: none; 60 draws every frame): the runtime paces requestAnimationFrame, since Chrome renders in software. */
  idleFps?: number;
  /** Optional motor-noise model for clicks (pointer-xy), e.g. {"scatter": "gaussian", "sdPx": 4}; off without it. */
  pointer?: { scatter: "gaussian" | "fitts"; sdPx?: number | Record<string, number>; effectiveWidthPx?: number | Record<string, number> };
}

/** Study folders and files that hold human results or runs. No source may be, contain or reach them. */
const PROTECTED = new Set(["human.json", "campaigns", "runs", "deleted"]);
/**
 * Where a study source really is (symlinks resolved), or why it may not be used. One rule for the
 * website, the executor and knowledge saving:
 * - a source resolves inside the study folder, never to the folder itself, human.json, campaigns/,
 *   runs/ or deleted/;
 * - only a project folder may live elsewhere on this machine (an engine project), and only when
 *   workspace.json gives it as an absolute path outside the workbench folder, holding no study.
 * The problem completes "Source '<id>' (<label>) …" and names no absolute path.
 *
 * Paths are compared by the names they have on disk (realPath), never as written: "HUMAN.JSON",
 * "human.jſon", "runſ/…" or, on Windows, "human.json." and short names open the protected files on
 * case-insensitive volumes. Protected folders count in every study folder on the way (a study kept
 * inside another one), and a hard link is refused (its other name may be human.json).
 */
export function sourceLocation(dir: string, kind: string, declaredValue: unknown): { path: string; problem?: undefined } | { problem: string; path?: undefined } {
  const declared = typeof declaredValue === "string" ? unquotePath(declaredValue) : declaredValue;
  if (typeof declared !== "string" || !declared) return { problem: "has no file on this machine (workspace.json → sources)" };
  const shown = isAbsolute(declared) ? `…/${basename(declared)}` : declared;
  const alias = windowsAliasProblem(declared);
  if (alias) return { problem: `points at ${shown}, which ${alias}. Write the name as it is on disk (workspace.json → sources)` };
  let real: string, study: string;
  try {
    study = realPath(dir);
    real = realPath(resolve(dir, declared));
  } catch {
    return { problem: `points at ${shown}, which does not exist` };
  }
  if (within(real, study))
    return { problem: "points at the study folder or a folder around it, which holds the human results. Point it at a file or subfolder inside the study folder (workspace.json → sources)" };
  const refusal = agentRefusal(real);
  if (refusal === "hardlink")
    return { problem: "points at a file with more than one name on disk (a hard link), which may be human results or run records. Copy the file instead of linking it (workspace.json → sources)" };
  if (refusal === "alias") return { problem: `points at ${shown}, a Windows short name (~1) that could not be resolved. Write the full name (workspace.json → sources)` };
  if (refusal || (inside(study, real) && PROTECTED.has(nameKey(relative(study, real).split(sep)[0]))))
    return { problem: "points at human results or run records (human.json, campaigns/, runs/, deleted/), which agents must never get. Point it elsewhere (workspace.json → sources)" };
  if (inside(study, real)) return { path: real };
  if (kind !== "project")
    return { problem: `points outside the study folder (${shown}). Copy the file into the study folder, for example evidence/ or data/, and point workspace.json → sources there` };
  if (!isAbsolute(declared))
    return { problem: `points outside the study folder (${shown}). A project folder elsewhere on this machine must be given as an absolute path in workspace.json → sources` };
  // Real paths on both sides, letter case ignored on macOS and Windows: "/XR-STUDY-SIM/…" is the workbench too.
  const repo = realPath(repoRoot);
  if (within(repo, real) || within(real, repo))
    return { problem: "points into the workbench folder but outside this study. Keep the project inside the study folder, or give a folder outside the workbench" };
  if (existsSync(join(real, "study.json")) || existsSync(join(real, "human.json")))
    return { problem: `points at a study folder or human results (${shown}). Point it at the engine project itself` };
  return { path: real };
}
/**
 * A source file of the study in `dir` that sourceLocation allowed (`real`), read as checked: the
 * open file is the one that was checked, never a hard link or the study's human.json, even if
 * another process swaps the file meanwhile (readChecked). Its text is decoded as a Windows or macOS
 * program saved it (decodeText); `note` says how when that was not UTF-8 ("" otherwise). A refusal
 * is a ReadRefused (its `problem` completes "Source '<id>' …").
 */
export async function readSourceText(dir: string, real: string, opts: { maxBytes?: number; name?: string } = {}) {
  const bytes = await readChecked(real, { protect: [join(dir, "human.json")], maxBytes: opts.maxBytes });
  const { text, encoding } = decodeText(bytes);
  return { bytes, text, note: encodingNote(opts.name ?? basename(real), encoding) };
}
/**
 * A file the workbench may write in a study folder: inside the folder after resolving symlinks on
 * the way, never a link itself (symbolic or hard), never human.json, and (unless `records`, for
 * loading runs) never in campaigns/, runs/ or deleted/ of this or a nested study. Names are
 * compared as the volume does (see sourceLocation).
 */
export function studyWriteTarget(dir: string, rel: string, opts: { records?: boolean } = {}): string {
  const alias = windowsAliasProblem(rel);
  requireThat(!alias, `Not a usable file name: it ${alias}.`);
  const target = resolve(dir, rel);
  requireThat(within(resolve(dir), target) && target !== resolve(dir), "Not inside the study folder.");
  const study = realPath(dir);
  // The nearest part of the path that exists, with symlinks resolved, must still be in the study.
  let existing = target;
  while (!lstatSync(existing, { throwIfNoEntry: false })) existing = dirname(existing);
  requireThat(existing !== target || !lstatSync(target).isSymbolicLink(), "This file is a link; the workbench writes only plain files in the study folder.");
  let real: string;
  try {
    real = join(realPath(existing), relative(existing, target));
  } catch {
    throw new Error("Not inside the study folder (a folder on the way is a broken link).");
  }
  requireThat(inside(study, real) && !within(real, study), "Not inside the study folder (a folder on the way links elsewhere).");
  const first = nameKey(relative(study, real).split(sep)[0]);
  const refusal = agentRefusal(real);
  requireThat(
    refusal !== "human" && first !== "human.json" && (opts.records || (refusal !== "records" && !PROTECTED.has(first))),
    "Knowledge is never written to human.json, campaigns/, runs/ or deleted/.",
  );
  requireThat(refusal !== "hardlink", "This file has more than one name on disk (a hard link), so writing it would change another file too. Remove the link first.");
  requireThat(refusal !== "alias", "Not a usable file name: it is a Windows short name (~1) that could not be resolved.");
  return real;
}

/**
 * Sources that a configuration reads but that have no file or folder on this machine
 * (workspace.json → sources), or whose file may not be given to agents (see sourceLocation).
 * Such a configuration must not run: the agent would get nothing, or only the source's one-line
 * description, while the audit counts it as delivered.
 * Objective records come from human.json as declared inputs and need no file.
 */
export function missingSources(dir: string, study: Study, manifest: WorkspaceManifest, sourceIds: string[]) {
  return sourceIds.flatMap((id) => {
    const s = study.sources.find((x) => x.id === id);
    if (!s || s.kind === "objective-records") return [];
    const where = sourceLocation(dir, s.kind, manifest.sources?.[id]);
    if (where.problem !== undefined) return [{ id, label: s.label, message: `Source '${id}' (${s.label}) ${where.problem}.` }];
    const path = where.path;
    // Participant-specific knowledge must exist for every participant, with no empty field.
    if ((PARTICIPANT_KINDS as readonly string[]).includes(s.kind)) {
      const problems = participantProblems(study, s.kind, path, s.fields ?? [], s.phases);
      const shown = String(manifest.sources?.[id] ?? "");
      if (problems.length) return [{ id, label: s.label, message: `Source '${id}' (${s.label}, ${isAbsolute(shown) ? `…/${basename(shown)}` : shown}) ${problems.join("; ")}. Participant-specific knowledge needs exactly one complete entry per participant: fix it on Evidence & knowledge.` }];
    }
    return [];
  });
}

// ---------- what a campaign froze: source fingerprints ----------
/** Kinds whose content reaches the agent as it was frozen. Project folders are read live (engines rewrite them when opened). */
const FINGERPRINTED = ["brief", "evidence", "demographics", "trajectory"];
export interface SourceFingerprint {
  path: string;
  sha256: string | null;
}
/**
 * Relative paths with "/" on every system, sorted by their UTF-8 bytes: the same list on Windows
 * and POSIX. Mapping comes first: "p10\a.csv" sorts before "p1\a.csv" but after "p1/a.csv".
 */
export function portableOrder(paths: string[], separator: string = sep): string[] {
  return paths.map((p) => p.split(separator).join("/")).sort((a, b) => Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b, "utf8")));
}
/**
 * sha256 of a file, or of a folder's files (relative path and content, in portable order; dot
 * files and OS clutter such as desktop.ini, Thumbs.db and ~$ lock files left out, see ignoredName).
 */
export function sourceHash(path: string): string | null {
  if (!existsSync(path)) return null;
  const h = createHash("sha256");
  if (!statSync(path).isDirectory()) return h.update(readFileSync(path)).digest("hex");
  const walk = (rel: string): string[] =>
    readdirSync(join(path, rel), { withFileTypes: true })
      .filter((e) => !ignoredName(e.name))
      .flatMap((e) => (e.isDirectory() ? walk(join(rel, e.name)) : [join(rel, e.name)]));
  for (const f of portableOrder(walk(""))) h.update(f).update("\0").update(createHash("sha256").update(readFileSync(join(path, f))).digest("hex")).update("\n");
  return h.digest("hex");
}
/** Fingerprints of the sources the configurations read, as they are on disk now (null where a source may not be used). */
export function sourceFingerprints(dir: string, study: Study, manifest: WorkspaceManifest, sourceIds?: string[]): Record<string, SourceFingerprint> {
  const ids = sourceIds ?? study.sources.map((s) => s.id);
  return Object.fromEntries(
    study.sources
      .filter((s) => ids.includes(s.id) && FINGERPRINTED.includes(s.kind) && typeof manifest.sources?.[s.id] === "string")
      .map((s) => {
        const where = sourceLocation(dir, s.kind, manifest.sources![s.id]);
        return [s.id, { path: manifest.sources![s.id], sha256: where.path ? sourceHash(where.path) : null }];
      }),
  );
}
const fingerprintFile = (id: string, campaignId: string) => join(workspaceDir(id), "campaigns", campaignId, "sources.json");
/** What a campaign's sources.json records: the sources its configurations read and the WebXR app, as they are on disk now. */
export interface SourceRecord {
  campaignId: string;
  recordedAt: string;
  sources: Record<string, SourceFingerprint>;
  app: AppFingerprint | null;
}
export function sourceRecord(dir: string, manifest: WorkspaceManifest, campaign: Campaign, recordedAt = new Date().toISOString()): SourceRecord | null {
  const study = campaign.suite.study;
  if (!study) return null;
  const used = [...new Set(campaign.suite.conditions.flatMap((c) => c.recipe.protocol?.sourceIds ?? []))];
  return { campaignId: campaign.id, recordedAt, sources: sourceFingerprints(dir, study, manifest, used), app: appFingerprint(dir, manifest) };
}
/** sources.json as freezing writes it (and the example suites' starter campaigns ship it). */
export const sourceRecordText = (record: SourceRecord) => pretty(record);
/** Records the sources a campaign freezes (written beside campaign.json, whose digest it does not touch). */
export async function saveSourceFingerprints(id: string, campaign: Campaign) {
  const { dir, manifest } = await readStudyFolder(id);
  const record = sourceRecord(dir, manifest, campaign);
  if (record) await writeFile(fingerprintFile(id, campaign.id), sourceRecordText(record));
}
// ---------- what a campaign froze: the WebXR app ----------
/** The WebXR app as served to agents: its folder's files, its query and what workspace.json declares about it. */
export interface AppFingerprint {
  serve: string;
  query: string;
  /** sourceHash of the app folder (null when the folder cannot be used). */
  sha256: string | null;
  /** sha256 of the declared capabilities, actions and instructions (workspace.json → app). */
  declared: string;
}
export function appFingerprint(dir: string, manifest: WorkspaceManifest): AppFingerprint | null {
  const app = manifest.app;
  if (!app || typeof app !== "object") return null;
  const where = typeof app.serve === "string" ? sourceLocation(dir, "project", app.serve) : { problem: "missing" };
  // The motor-noise model and the settle time are part of what agents experience; recorded only when
  // declared, so apps frozen before these existed keep their fingerprint.
  const declared = JSON.stringify({
    capabilities: app.capabilities ?? null,
    actions: app.actions ?? null,
    instructions: app.instructions ?? null,
    ...(app.pointer !== undefined ? { pointer: app.pointer } : {}),
    ...(app.settleMs !== undefined ? { settleMs: app.settleMs } : {}),
    ...(app.idleFps !== undefined ? { idleFps: app.idleFps } : {}),
  });
  return {
    serve: String(app.serve ?? ""),
    query: String(app.query ?? ""),
    sha256: where.path ? sourceHash(where.path) : null,
    declared: createHash("sha256").update(declared).digest("hex"),
  };
}
/**
 * Why the WebXR app differs from the one the campaign froze (its folder's files, the query or the
 * declarations in workspace.json → app), or null. Campaigns frozen before the app was recorded
 * refuse nothing. Engine project folders are never fingerprinted (engines rewrite them).
 */
export async function changedApp(id: string, campaign: Campaign, manifest: WorkspaceManifest): Promise<string | null> {
  return changedAppIn(workspaceDir(id), manifest, fingerprintFile(id, campaign.id));
}
/** changedApp for a study folder and the campaign's sources.json given as paths (the command line). */
export async function changedAppIn(dir: string, manifest: WorkspaceManifest, file: string): Promise<string | null> {
  if (!existsSync(file)) return null;
  const frozen = await load<{ app?: AppFingerprint | null }>(file);
  if (frozen.app === undefined) return null;
  const now = appFingerprint(dir, manifest);
  const f = frozen.app;
  if (!f && !now) return null;
  const tail = "changed after this campaign was frozen. Freeze a new campaign, or Continue / rerun to use the new version.";
  if (!f || !now) return `The WebXR app (workspace.json → app) ${tail}`;
  if (now.serve !== f.serve) return `The WebXR app (${f.serve}, now ${now.serve}) ${tail}`;
  if (now.query !== f.query) return `The WebXR app's query (${f.query}, now ${now.query}) ${tail}`;
  if (now.sha256 !== f.sha256) return `The WebXR app (${f.serve}) ${tail}`;
  if (now.declared !== f.declared) return `The WebXR app's capabilities, actions or instructions (workspace.json → app) ${tail}`;
  return null;
}
/**
 * Sources whose file changed since the campaign was frozen, with the message for the researcher.
 * Campaigns frozen before fingerprints were recorded have none, and nothing is refused for them.
 */
export async function changedSources(id: string, campaign: Campaign, manifest: WorkspaceManifest): Promise<{ id: string; message: string }[]> {
  return changedSourcesIn(workspaceDir(id), campaign, manifest, fingerprintFile(id, campaign.id));
}
/** changedSources for a study folder and the campaign's sources.json given as paths (the command line). */
export async function changedSourcesIn(dir: string, campaign: Campaign, manifest: WorkspaceManifest, file: string): Promise<{ id: string; message: string }[]> {
  const study = campaign.suite.study;
  if (!existsSync(file) || !study) return [];
  const frozen = await load<{ sources: Record<string, SourceFingerprint> }>(file);
  const now = sourceFingerprints(dir, study, manifest, Object.keys(frozen.sources));
  return Object.entries(frozen.sources).flatMap(([sid, f]) => {
    const current = now[sid];
    if (current && current.path === f.path && current.sha256 === f.sha256) return [];
    const label = study.sources.find((s) => s.id === sid)?.label ?? sid;
    const where = current && current.path !== f.path ? `${f.path}, now ${current.path}` : f.path;
    return [{ id: sid, message: `${label} (${where}) changed after this campaign was frozen. Freeze a new campaign, or Continue / rerun to use the new version.` }];
  });
}
/**
 * A continuation runs again every configuration that reads a source changed since the campaign it
 * continues was frozen: its finished runs used the old version, so they are not reused. Returns the
 * change set with those configurations in rerunConditions (dropped ones left out) and a line per
 * configuration for the researcher.
 */
export function rerunChangedSources(
  previous: Campaign,
  changed: { id: string }[],
  changes: CampaignContinuation,
): { changes: CampaignContinuation; notes: string[]; conditionIds: string[] } {
  const study = previous.suite.study;
  const dropped = new Set(changes?.dropConditions ?? []);
  const hit = study
    ? previous.suite.conditions.flatMap((c) => {
        const ids = (c.recipe.protocol?.sourceIds ?? []).filter((s) => changed.some((x) => x.id === s));
        return c.kind === "llm" && ids.length && !dropped.has(c.id) ? [{ c, labels: ids.map((s) => study.sources.find((x) => x.id === s)?.label ?? s) }] : [];
      })
    : [];
  if (!hit.length) return { changes, notes: [], conditionIds: [] };
  const conditionIds = hit.map((h) => h.c.id);
  return {
    changes: { ...changes, rerunConditions: [...new Set([...(changes?.rerunConditions ?? []), ...conditionIds])] },
    notes: hit.map((h) => `${h.labels.join(", ")} changed since this campaign was frozen: ${h.c.label} runs again (its finished runs used the old version).`),
    conditionIds,
  };
}
/**
 * A continuation also runs again every configuration that plays the WebXR app when the app changed
 * since the campaign it continues was frozen (changedApp's message): its finished runs played the
 * old app. Same shape as rerunChangedSources.
 */
export function rerunChangedApp(
  previous: Campaign,
  appChange: string | null,
  changes: CampaignContinuation,
): { changes: CampaignContinuation; notes: string[]; conditionIds: string[] } {
  const study = previous.suite.study;
  const dropped = new Set(changes?.dropConditions ?? []);
  const hit =
    appChange && study
      ? previous.suite.conditions.filter((c) => c.kind === "llm" && !dropped.has(c.id) && c.recipe.protocol && c.recipe.protocol.tools.includes("xr-interact") && runtimeFor(study, c.recipe.protocol) === "webxr")
      : [];
  if (!hit.length) return { changes, notes: [], conditionIds: [] };
  const conditionIds = hit.map((c) => c.id);
  return {
    changes: { ...changes, rerunConditions: [...new Set([...(changes?.rerunConditions ?? []), ...conditionIds])] },
    notes: hit.map((c) => `The WebXR app changed since this campaign was frozen: ${c.label} runs again (its finished runs played the old version).`),
    conditionIds,
  };
}
export interface WorkspaceInfo {
  id: string;
  title: string;
  suite: string | null;
  description: string | null;
  synthetic: boolean;
  engine: string;
  hasAgents: boolean;
  hasHuman: boolean;
  campaigns: number;
}
// Also files a Windows program saved with a byte-order mark (PowerShell 5.1) or as UTF-16.
const load = <T>(path: string) => readJsonFile<T>(path);
/**
 * workspace.json, with every path as written but without surrounding quotes, which a path pasted
 * from Windows Explorer ("Copy as path") brings along.
 */
export async function loadManifest(dir: string): Promise<WorkspaceManifest> {
  if (!existsSync(join(dir, "workspace.json"))) return {};
  const m = await load<WorkspaceManifest>(join(dir, "workspace.json"));
  if (!m || typeof m !== "object") return m;
  const sources = m.sources && typeof m.sources === "object" ? Object.fromEntries(Object.entries(m.sources).map(([k, v]) => [k, typeof v === "string" ? unquotePath(v) : v])) : m.sources;
  const app = m.app && typeof m.app === "object" && typeof m.app.serve === "string" ? { ...m.app, serve: unquotePath(m.app.serve) } : m.app;
  return { ...m, ...(sources ? { sources } : {}), ...(app ? { app } : {}) };
}
const pretty = (x: unknown) => JSON.stringify(x, null, 2) + "\n";

/**
 * Resolve a study ID ("examples/graphics-quality") to its folder. Only the canonical spelling is
 * accepted (root/name exactly as listed, same letter case), so a study has exactly one ID: "./",
 * "//", a trailing "/" or another letter case would otherwise give the same folder a second
 * executor, cache entry or lock.
 *
 * A study may also sit one level inside another study, as a variant of it
 * ("examples/graphics-quality/apple-vision-pro": suite 3-a inside suite 3). Its parent must be a
 * study, and the variant's folder is never one of the parent's record folders (campaigns/, runs/,
 * deleted/) or its starter/. The variant has its own ID, campaigns and runs; the parent's sources
 * never include it, and agents never get the records of either (runtimes/guard.ts).
 */
const NAME = "[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}";
const STUDY_ID = new RegExp(`^(examples|private/studies)/(${NAME})(?:/(${NAME}))?$`);
/** Folders inside a study that hold its records or starter, never a variant study. */
const NOT_A_VARIANT = new Set(["campaigns", "runs", "deleted", "starter"]);
export function workspaceDir(id: string): string {
  const m = typeof id === "string" ? STUDY_ID.exec(id) : null;
  requireThat(
    m && !m[2].endsWith(".") && !(m[3] ?? "").endsWith(".") && !(m[3] && NOT_A_VARIANT.has(m[3].toLowerCase())),
    "Invalid study ID. Use the form examples/<name> or private/studies/<name> (or <study>/<variant> for a study inside a study), as listed on the home page.",
  );
  const base = resolve(repoRoot, m![1]);
  const top = join(base, m![2]);
  const dir = m![3] ? join(top, m![3]) : top;
  // Case-insensitive file systems (macOS, Windows) would also open "Study" for "study": require the exact names.
  requireThat(existsSync(join(dir, "study.json")) && readdirSync(base).includes(m![2]) && (!m![3] || (existsSync(join(top, "study.json")) && readdirSync(top).includes(m![3]))), `No study found at ${id}.`);
  return dir;
}
export async function listWorkspaces(): Promise<WorkspaceInfo[]> {
  const out: WorkspaceInfo[] = [];
  for (const r of roots) {
    const base = resolve(repoRoot, r);
    if (!existsSync(base)) continue;
    // Each study folder, and each variant study one level inside it (see workspaceDir).
    const found: { dir: string; id: string }[] = [];
    for (const entry of await readdir(base, { withFileTypes: true })) {
      const dir = join(base, entry.name);
      if (!entry.isDirectory() || !existsSync(join(dir, "study.json"))) continue;
      const id = `${r.split(sep).join("/")}/${entry.name}`;
      found.push({ dir, id });
      for (const inner of await readdir(dir, { withFileTypes: true }))
        if (inner.isDirectory() && !NOT_A_VARIANT.has(inner.name.toLowerCase()) && !inner.name.startsWith(".") && existsSync(join(dir, inner.name, "study.json")))
          found.push({ dir: join(dir, inner.name), id: `${id}/${inner.name}` });
    }
    for (const { dir, id } of found) {
      try {
        const study = await load<Study>(join(dir, "study.json"));
        const manifest = await loadManifest(dir);
        out.push({
          id,
          // Bounded, so one oversized file cannot bloat the study list for everyone.
          title: String(manifest.title ?? study.title).slice(0, 300),
          suite: typeof manifest.suite === "string" ? manifest.suite.slice(0, 300) : null,
          description: typeof manifest.description === "string" ? manifest.description.slice(0, 2000) : null,
          synthetic: study.synthetic,
          engine: study.runtime.engine,
          hasAgents: existsSync(join(dir, "agents.json")),
          hasHuman: existsSync(join(dir, "human.json")),
          // Campaign folders only (not campaigns/.starters.json, which records an installed starter).
          campaigns: existsSync(join(dir, "campaigns")) ? (await readdir(join(dir, "campaigns"))).filter((n) => existsSync(join(dir, "campaigns", n, "campaign.json"))).length : 0,
        });
      } catch {
        // Skip folders whose study does not parse; `study-check` explains them.
      }
    }
  }
  return out.sort((a, b) => (a.suite ?? a.title).localeCompare(b.suite ?? b.title));
}
/** The study, its sources and comparisons, without checking the configurations against it. */
export async function readStudyFolder(id: string) {
  const dir = workspaceDir(id);
  const study = validateStudy(await load(join(dir, "study.json")));
  const comparisons = existsSync(join(dir, "comparisons.json")) ? await load<Comparison[]>(join(dir, "comparisons.json")) : [];
  const manifest = await loadManifest(dir);
  return { dir, study, comparisons, manifest };
}
export async function readWorkspace(id: string) {
  const folder = await readStudyFolder(id);
  const agents = existsSync(join(folder.dir, "agents.json"))
    ? validateAgents(folder.study, await load<AgentProtocol[]>(join(folder.dir, "agents.json")))
    : null;
  return { ...folder, agents };
}
/**
 * The workspace for the website, even when its saved files disagree (for example configurations
 * that no longer fit an edited study): the configurations as saved, and a problem that says what
 * to fix. Saving again is refused until they fit.
 */
export async function readWorkspaceForEditing(id: string) {
  const folder = await readStudyFolder(id);
  const path = join(folder.dir, "agents.json");
  const none: ConfigProblem[] = [];
  if (!existsSync(path)) return { ...folder, agents: null, problem: null as string | null, problems: none };
  const raw = await load<unknown>(path);
  try {
    return { ...folder, agents: validateAgents(folder.study, raw as AgentProtocol[]), problem: null as string | null, problems: none };
  } catch (e) {
    const usable = Array.isArray(raw) && raw.every((a) => a && typeof a === "object" && Array.isArray(a.sourceIds) && Array.isArray(a.tools) && a.model && typeof a.id === "string");
    const problems = usable ? configProblems(folder.study, raw as AgentProtocol[]) : none;
    // Name the configuration and what it names that the study lacks, not only the first refusal.
    const named = problems.filter((p) => p.unknownSources.length || p.unknownOutcomes.length || p.unknownCases.length);
    const what = named.length ? named.map(describeConfigProblem).join("; ") + "." : (e as Error).message;
    return {
      ...folder,
      agents: usable ? (raw as AgentProtocol[]) : null,
      problem: `The saved agent configurations (agents.json) do not fit the saved study (study.json): ${what} Fix this on Agent configurations and save${usable ? "" : "; agents.json could not be read, so templates are shown instead"}.`,
      problems,
    };
  }
}
/** What one saved configuration names that the saved study does not have, and why it does not fit. */
export interface ConfigProblem {
  configId: string;
  label: string;
  unknownSources: string[];
  unknownOutcomes: string[];
  unknownCases: string[];
  /** The validation message for this configuration on its own (null when it fits on its own). */
  message: string | null;
}
/** Per configuration: the source, measure and task IDs it names that the study lacks (for the website's fix). */
export function configProblems(study: Study, agents: AgentProtocol[]): ConfigProblem[] {
  const sources = new Set(study.sources.map((s) => s.id));
  const outcomes = new Set(study.outcomes.map((o) => o.id));
  const cases = new Set(study.cases.map((c) => c.id));
  const ids = (x: unknown) => (Array.isArray(x) ? x.filter((v): v is string => typeof v === "string") : []);
  // One configuration on its own: planned contrasts name other configurations, so they are left out here.
  const alone = { ...study, analysis: { ...study.analysis, contrasts: [] } };
  return agents.flatMap((a) => {
    const unknownSources = [...new Set([...ids(a.sourceIds), ...ids(a.requiredSourceIds)])].filter((x) => !sources.has(x));
    const unknownOutcomes = [...new Set([...ids(a.targets), ...ids(a.inputs)])].filter((x) => !outcomes.has(x));
    const unknownCases = ids(a.requiredCaseIds).filter((x) => !cases.has(x));
    let message: string | null = null;
    try {
      validateAgents(alone, [a]);
    } catch (e) {
      message = (e as Error).message;
    }
    if (!message && !unknownSources.length && !unknownOutcomes.length && !unknownCases.length) return [];
    return [{ configId: String(a.id), label: typeof a.label === "string" ? a.label : String(a.id), unknownSources, unknownOutcomes, unknownCases, message }];
  });
}
function describeConfigProblem(p: ConfigProblem) {
  const list = (one: string, xs: string[]) => (xs.length ? `${xs.length === 1 ? one : `${one}s`} ${xs.map((x) => `"${x}"`).join(", ")}` : "");
  const parts = [list("source", p.unknownSources), list("measure", p.unknownOutcomes), list("task", p.unknownCases)].filter(Boolean);
  return `${p.label} (${p.configId}) names ${parts.join(", ")}, which the study does not have`;
}
/**
 * Save the study, configurations and comparisons in one step: whatever is not sent is taken as
 * saved, and all of them are checked together before anything is written, so a refused save
 * leaves every file as it was.
 */
export async function saveWorkspace(
  id: string,
  update: { study?: Study; agents?: AgentProtocol[]; comparisons?: Comparison[] },
) {
  const dir = workspaceDir(id);
  const study = validateStudy(update.study ?? (await load(join(dir, "study.json"))));
  // A participant field named like a measure is refused here as when knowledge is saved.
  const measureField = update.study ? measureNamedFieldProblem(study) : null;
  requireThat(!measureField, measureField ?? "");
  const savedAgents = !update.agents && existsSync(join(dir, "agents.json")) ? await load<AgentProtocol[]>(join(dir, "agents.json")) : null;
  let agents: AgentProtocol[] | null = null;
  if (update.agents) {
    agents = validateAgents(study, update.agents);
    checkNewConfigurations(study, agents);
    // Names tell configurations apart in the executor, the analyzer and figures (frozen campaigns keep theirs).
    const unnamed = agents.filter((a) => !a.label.trim()).map((a) => a.id);
    requireThat(!unnamed.length, `Every configuration needs a name: ${unnamed.join(", ")} ${unnamed.length === 1 ? "has" : "have"} none. Name ${unnamed.length === 1 ? "it" : "them"} on Agent configurations.`);
    const byName = new Map<string, string[]>();
    for (const a of agents) byName.set(a.label.trim().toLowerCase(), [...(byName.get(a.label.trim().toLowerCase()) ?? []), a.id]);
    const twice = [...byName.values()].filter((ids) => ids.length > 1);
    requireThat(!twice.length, `Two configurations cannot share a name: ${twice.map((ids) => `${ids.join(" and ")} are both called "${agents!.find((a) => a.id === ids[0])!.label.trim()}"`).join("; ")}. Rename one on Agent configurations.`);
  } else if (savedAgents)
    try {
      agents = validateAgents(study, savedAgents);
    } catch (e) {
      throw new Error(`This change does not fit the saved agent configurations: ${(e as Error).message} Change those configurations on Agent configurations and save the study and configurations together.`);
    }
  const comparisons = update.comparisons === undefined ? null : validateComparisons(update.comparisons);
  if (comparisons) {
    // Comparisons name configurations: those of agents.json and those of the study's campaigns
    // (a continuation can add a model arm that agents.json does not have). With the study, a
    // comparison across levels (population vs individual) is refused as the analyzer would skip it.
    const known = new Map<string, AgentProtocol>((agents ?? []).map((a) => [a.id, a]));
    for (const c of await listCampaigns(id))
      for (const cond of c.suite.conditions) if (!known.has(cond.id) && cond.recipe.protocol) known.set(cond.id, { ...cond.recipe.protocol, model: c.model } as AgentProtocol);
    const { problems } = explainComparisons(comparisons, study, [...known.values()]);
    requireThat(!problems.length, problems.join(" "));
  }
  if (update.study) await writeFile(join(dir, "study.json"), pretty(study));
  if (update.agents) await writeFile(join(dir, "agents.json"), pretty(agents));
  if (comparisons) await writeFile(join(dir, "comparisons.json"), pretty(comparisons));
}
/** Human reference: never sent to the planner UI; only the executor (inputs) and analyzer read it. */
export async function readHuman(id: string): Promise<HumanData | null> {
  const path = join(workspaceDir(id), "human.json");
  return existsSync(path) ? load<HumanData>(path) : null;
}

// ---------- campaigns and runs ----------
export async function saveCampaign(id: string, campaign: Campaign) {
  const dir = join(workspaceDir(id), "campaigns", campaign.id);
  await mkdir(dir, { recursive: true });
  const path = join(dir, "campaign.json");
  requireThat(!existsSync(path), "A frozen campaign is never overwritten.");
  await writeFile(path, pretty(campaign), { flag: "wx" });
}
export async function listCampaigns(id: string): Promise<Campaign[]> {
  const dir = join(workspaceDir(id), "campaigns");
  if (!existsSync(dir)) return [];
  const list: Campaign[] = [];
  for (const name of await readdir(dir)) {
    const path = join(dir, name, "campaign.json");
    if (!existsSync(path)) continue;
    const c = await load<Campaign>(path);
    // A campaign lives in the folder named after its ID; a copy under another name is not listed.
    if (c?.id === name) list.push(c);
  }
  return list.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}
/** Campaign IDs are simple names; every lookup and folder use checks this first. */
export const CAMPAIGN_ID = /^[a-zA-Z0-9_-]{1,200}$/;
export async function readCampaign(id: string, campaignId: string): Promise<Campaign> {
  requireThat(typeof campaignId === "string" && CAMPAIGN_ID.test(campaignId), "Invalid campaign ID.");
  const path = join(workspaceDir(id), "campaigns", campaignId, "campaign.json");
  requireThat(existsSync(path), "Unknown campaign. It may have been deleted; reload the page.");
  const campaign = await load<Campaign>(path);
  requireThat(campaign?.id === campaignId, "This campaign folder holds a campaign with another ID; it cannot be used.");
  return campaign;
}
export function runDir(id: string, campaignId: string) {
  requireThat(typeof campaignId === "string" && CAMPAIGN_ID.test(campaignId), "Invalid campaign ID.");
  return join(workspaceDir(id), "runs", campaignId);
}
export async function readReceipts(id: string, campaignIds: string[]): Promise<CampaignReceipt[]> {
  const out: CampaignReceipt[] = [];
  for (const c of campaignIds) {
    const path = join(runDir(id, c), "receipts.jsonl");
    if (!existsSync(path)) continue;
    const text = (await readFile(path, "utf8")).trim();
    if (text) out.push(...text.split(/\n/).map((l) => JSON.parse(l) as CampaignReceipt));
  }
  return out;
}
/** The error given to a completed receipt whose result file is not in the study (see receiptsWithResults). */
export const RESULT_MISSING = "Recorded as completed, but its result file is not in the study (for example, a runs zip carried the record without it). Run the session again.";
/**
 * Receipts of the given campaigns as analyze and continue count them: a completed receipt whose
 * result file (its output, results/<job>.json) is not a file in the campaign's run folder counts as
 * a failed attempt, so its session is neither finished nor reused.
 */
export async function receiptsWithResults(id: string, campaignIds: string[]): Promise<CampaignReceipt[]> {
  const out: CampaignReceipt[] = [];
  for (const c of campaignIds) {
    const dir = runDir(id, c);
    for (const r of await readReceipts(id, [c])) {
      const rel = r.status === "completed" ? r.output?.path : null;
      const ok = r.status !== "completed" || (typeof rel === "string" && /^results\/[A-Za-z0-9_-]{1,400}\.json$/.test(rel) && !!lstatSync(join(dir, ...rel.split("/")), { throwIfNoEntry: false })?.isFile());
      out.push(ok ? r : { ...r, status: "failed", output: null, error: RESULT_MISSING });
    }
  }
  return out;
}
/**
 * Result bundles of the given campaigns (one bundle per campaign) for lineage analysis. Read only
 * from plain folders and files of the study: a link at runs/, runs/<campaign>/ or its results/
 * (or a result file that is a link) could lead out of the study, and is refused.
 */
export async function readResults(id: string, study: Study, campaignIds: string[]): Promise<ResultBundle[]> {
  const bundles: ResultBundle[] = [];
  const root = workspaceDir(id);
  const linked = (p: string) => !!lstatSync(p, { throwIfNoEntry: false })?.isSymbolicLink();
  for (const c of campaignIds) {
    const dir = join(runDir(id, c), "results");
    const link = [join(root, "runs"), runDir(id, c), dir].find(linked);
    requireThat(!link, `${relative(root, link ?? "").split(sep).join("/")} in the study folder is a link. Results are read only from the study's own folders: replace the link with the folder itself.`);
    if (!existsSync(dir)) continue;
    const runs: RunResult[] = [];
    for (const f of (await readdir(dir)).filter((x) => x.endsWith(".json"))) {
      requireThat(lstatSync(join(dir, f)).isFile(), `runs/${c}/results/${f} is not a plain file (a link?). Results are read only from the study's own files: replace it with the file itself.`);
      runs.push(await load<RunResult>(join(dir, f)));
    }
    if (runs.length) bundles.push({ schemaVersion: "1.0", studyId: study.id, runs });
  }
  return bundles;
}

/**
 * A new study folder under private/studies with a valid placeholder study, until "Understand study"
 * drafts the real description. Validated before anything is created, so a failure leaves no folder.
 */
/**
 * The folder name for a typed study name: lower-case a–z, digits and single dashes. Accented
 * letters keep their base letter (Übung → ubung, é → e, ß → ss); other characters (other scripts,
 * spaces, "/") become a dash.
 */
export function studyFolderName(raw: string): string {
  const latin = String(raw ?? "")
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .replace(/ß/g, "ss")
    .replace(/[æÆ]/g, "ae")
    .replace(/[œŒ]/g, "oe")
    .replace(/[øØ]/g, "o")
    .replace(/[łŁ]/g, "l")
    .replace(/[đĐ]/g, "d")
    .replace(/[þÞ]/g, "th");
  return latin.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/-{2,}/g, "-").replace(/^-+|-+$/g, "").slice(0, 60).replace(/-+$/, "");
}
export async function createStudy(rawName: string) {
  const typed = String(rawName ?? "").trim();
  const name = studyFolderName(typed);
  // Said whenever the folder is not named as typed (apart from letter case and spaces as dashes).
  const as = name !== typed.toLowerCase().replace(/\s+/g, "-") ? ` ("${typed}" becomes "${name}": folder names keep only a–z, digits and dashes)` : "";
  requireThat(
    name.length >= 2,
    /\p{L}/u.test(typed)
      ? `"${typed}" has no letters a folder name keeps (a–z, digits, dashes). Give the folder a name in Latin letters, for example my-study.`
      : "Give the study folder a name (letters, digits, dashes).",
  );
  requireThat(!windowsUnusableName(name), `"${name}" is a name Windows keeps for devices (CON, PRN, AUX, NUL, COM1–9, LPT1–9), so the study folder could not be opened there. Choose another name.`);
  const dir = join(repoRoot, "private", "studies", name);
  requireThat(!existsSync(dir), `A study folder "${name}" already exists${as}. Choose another name.`);
  const placeholder: Study = {
    schemaVersion: "1.0",
    id: name,
    title: "New study (draft it from your document)",
    researchQuestion: "Not stated yet: draft the study from your document with Understand study.",
    synthetic: false,
    design: "within-subjects",
    predictionLevel: "population",
    predictionTiming: "after-experience",
    conditions: [
      { id: "design-a", label: "Design A" },
      { id: "design-b", label: "Design B" },
    ],
    phases: [{ id: "main", label: "Main task", kind: "main" }],
    cases: [],
    participants: [
      { id: "p01", stratum: "ab", conditionOrder: ["design-a", "design-b"] },
      { id: "p02", stratum: "ba", conditionOrder: ["design-b", "design-a"] },
    ],
    sources: [{ id: "brief", label: "Study brief", kind: "brief", description: "Task description for agents." }],
    runtime: { engine: "custom", backend: "custom", observation: "mono", deviceProfile: "unspecified", requiredCapabilities: [] },
    outcomes: [{ id: "measure", label: "Measure", domain: "subjective", unit: "1-7", scale: "ordinal", aggregation: "arithmetic", family: "measure", weight: 1, phaseIds: ["main"], description: "Placeholder" }],
    analysis: { mode: "both", familyWeights: { measure: 1 }, bootstrapDraws: 1000, seed: 2026, tieTolerance: 1e-8, contrasts: [] },
  };
  const valid = validateStudy(placeholder);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "study.json"), JSON.stringify(valid, null, 2) + "\n");
  return { id: `private/studies/${name}`, ...(as ? { note: `Created private/studies/${name}${as}.` } : {}) };
}
