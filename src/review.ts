// Review state for an agent-drafted study: which files are under review and
// whether the researcher approved exactly their current contents.
import { writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { hash } from "./core/planner.js";
import { validateAgents, validateStudy } from "./core/validation.js";
import type { AgentProtocol, Study } from "./core/types.js";
import { readJsonFile } from "./files.js";
import { loadManifest, sourceFingerprints } from "./workspace.js";

export interface Approval {
  schemaVersion: "xr-study-approval/1";
  studyDigest: string;
  agentsDigest: string | null;
  /**
   * sha256 of each file the configurations get (brief, knowledge, participant tables; not a project
   * folder), as approved, by source ID. Approvals written before it was recorded have none and are
   * compared on the study and configurations alone.
   */
  sources?: Record<string, string | null>;
  approvedAt: string;
  note: string;
}
export const approvalPath = (studyPath: string) =>
  resolve(studyPath).replace(/\.json$/i, "") + ".approval.json";

export async function readReviewFiles(studyPath: string, agentsPath?: string) {
  const study = validateStudy(await readJsonFile(studyPath));
  const agents = agentsPath && existsSync(agentsPath)
    ? validateAgents(study, await readJsonFile<AgentProtocol[]>(agentsPath))
    : undefined;
  return { study, agents };
}
/**
 * The files the configurations (all of the study's sources without them) get, as on disk now: what
 * agents read beside the study and configurations. Empty for a study.json outside a study folder.
 */
async function agentFiles(studyPath: string, study: Study, agents?: AgentProtocol[]): Promise<Record<string, string | null>> {
  try {
    const dir = dirname(resolve(studyPath));
    const used = agents ? [...new Set(agents.flatMap((a) => a.sourceIds))] : undefined;
    const prints = sourceFingerprints(dir, study, await loadManifest(dir), used);
    return Object.fromEntries(Object.entries(prints).map(([id, f]) => [id, f.sha256]));
  } catch {
    return {};
  }
}
/**
 * Whether the saved study, configurations and the files they get are what was approved; `changed`
 * names what differs (the study, the configurations, a source by its name).
 */
export async function approvalState(studyPath: string, study: Study, agents?: AgentProtocol[]) {
  const path = approvalPath(studyPath);
  if (!existsSync(path)) return { approved: false, current: false, approval: null as Approval | null, changed: [] as string[] };
  const approval = await readJsonFile<Approval>(path);
  const changed: string[] = [];
  if (approval.studyDigest !== hash(study)) changed.push("the study");
  if (approval.agentsDigest !== (agents ? hash(agents) : null)) changed.push("the configurations");
  if (approval.sources) {
    const now = await agentFiles(studyPath, study, agents);
    const label = (id: string) => {
      const s = study.sources.find((x) => x.id === id);
      return s?.kind === "brief" ? "the study brief" : `"${s?.label ?? id}"`;
    };
    for (const id of [...new Set([...Object.keys(approval.sources), ...Object.keys(now)])].sort())
      if (approval.sources[id] !== now[id]) changed.push(label(id));
  }
  return { approved: true, current: !changed.length, approval, changed };
}
export async function approve(studyPath: string, study: Study, agents: AgentProtocol[] | undefined, note = "") {
  const approval: Approval = {
    schemaVersion: "xr-study-approval/1",
    studyDigest: hash(study),
    agentsDigest: agents ? hash(agents) : null,
    sources: await agentFiles(studyPath, study, agents),
    approvedAt: new Date().toISOString(),
    note,
  };
  await writeFile(approvalPath(studyPath), JSON.stringify(approval, null, 2) + "\n");
  return approval;
}
