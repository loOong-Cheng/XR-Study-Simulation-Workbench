// MCP runtimes a forecasting session can use to experience the XR app.
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import type { AgentProtocol, Study } from "../core/types.js";
import { isPathCommand, runtimeLimits, type Settings } from "../settings.js";
import type { WorkspaceManifest } from "../workspace.js";

export interface RuntimeStatus {
  id: string;
  label: string;
  available: boolean;
  builtIn: boolean;
  observations: ("mono" | "stereo-pair")[];
  capabilities: string[];
  message: string;
  /** Sessions of this runtime at the same time, when it has its own limit (WebXR, engines). */
  maxParallel?: number;
}
const labels: Record<string, string> = {
  none: "No app (text and files only)",
  webxr: "WebXR in headless Chrome (built in)",
  unreal: "Unreal Engine (your Unreal MCP with a study bridge)",
  unity: "Unity (Unity MCP)",
  visionos: "Apple Vision Pro (visionOS simulator)",
};
const missing: Record<string, string> = {
  unreal: "Unreal MCP runtime is not configured. Set its command in Settings on the machine that runs Unreal, or simulate the runs.",
  unity: "Unity MCP runtime is not configured. Set its command in Settings, or simulate the runs.",
  visionos: "Apple Vision Pro needs a visionOS simulator runtime, which is not configured. Simulate the runs or configure one in Settings.",
};

// ---------- the built-in WebXR runtime: what the app declares (workspace.json → app) ----------
/**
 * The start of the WebXR runtime's Chrome profile folder name (in the temporary folder) for one
 * attempt: the job's own part of its ID (configuration, participant, run: what follows the campaign
 * ID and "--"; the whole ID when it has none), a short hash of the whole job ID, and the attempt.
 * A folder left behind names its session, and the runner removes exactly that attempt's profile
 * after Stop (processes.ts → removeProfiles).
 */
export function webxrProfilePrefix(jobId: string, attempt: number | string): string {
  const id = jobId.replace(/[^A-Za-z0-9_-]/g, "");
  const sep = id.indexOf("--");
  const tail = (sep >= 0 ? id.slice(sep + 2) : id).slice(0, 32).replace(/^[-_]+|[-_]+$/g, "") || "job";
  const att = String(attempt).replace(/[^A-Za-z0-9]/g, "").slice(0, 8) || "0";
  return `xr-webxr-${tail}-${createHash("sha256").update(jobId).digest("hex").slice(0, 8)}-a${att}-`;
}
/** The device profile the built-in WebXR runtime reports in its "runtime" trace event. */
export const WEBXR_DEVICE_PROFILE = "webxr-desktop-browser-1280x720";
/**
 * Configurations that use the app through the built-in WebXR runtime, in a study whose device
 * (study.json → runtime.deviceProfile) is not the runtime's: the audit compares the two exactly
 * (protocol.ts → runtimeIssues), so every real app session would be a protocol deviation. Null when
 * they match or no configuration uses the WebXR app.
 */
export function webxrDeviceWarning(study: Study, agents: AgentProtocol[]): string | null {
  const users = agents.filter((a) => a.tools.includes("xr-interact") && runtimeFor(study, a) === "webxr");
  if (!users.length || study.runtime.deviceProfile === WEBXR_DEVICE_PROFILE) return null;
  const ids = users.map((a) => a.id);
  return `The study's device is "${study.runtime.deviceProfile}", but the built-in WebXR runtime reports "${WEBXR_DEVICE_PROFILE}", so every real app session of ${ids.slice(0, 4).join(", ")}${ids.length > 4 ? ", …" : ""} would be recorded as a protocol deviation. Set study.json → runtime.deviceProfile to "${WEBXR_DEVICE_PROFILE}" (the device the agents use; the participants' headset belongs in the study's description).`;
}
/** Capability names of the WebXR runtime and its app (docs/runtime-adapters.md → "The window.xrStudy contract"). */
export const WEBXR_CAPABILITIES: Record<string, string> = {
  screenshot: "mono screenshots; always provided (Chrome takes them)",
  look: "window.xrStudy.look(azimuth, polar) turns the viewpoint (tool look)",
  "pointer-select": "listObjects() and select(id): pick an object by its neutral ID (tools list_objects, select)",
  "pointer-xy": "point and click at screen positions (tools point_at, click) through window.xrStudy.pointer(x, y, kind), or real mouse events without it",
  actions: "the app's own task actions (tool act → window.xrStudy.act(name, args)), listed in workspace.json → app.actions or by window.xrStudy.actions()",
  "phase-events": "getState() reports phase, trial and done, so the practice and main tasks are told apart",
  "quality-lock": "the design is fixed by the URL; the participant cannot switch it",
};
/** An app without app.capabilities in workspace.json: the basic contract (start, getState, look, listObjects, select). */
export const WEBXR_BASIC_CAPABILITIES = ["look", "pointer-select", "phase-events"];
/** One of the app's own actions: its name (also the trace's action name), what it does, its parameters, and whether it is a task answer (default true). */
export type AppAction = { name: string; description?: string; params?: Record<string, unknown>; scored?: boolean };
/** The app's own actions declared in workspace.json → app.actions (malformed entries left out). */
export function appActions(manifest: WorkspaceManifest): AppAction[] {
  const list = manifest.app?.actions;
  return Array.isArray(list) ? list.map(normalAction).filter((a): a is AppAction => !!a) : [];
}
/** An action declaration in the documented shape, or null (also used by the runtime for window.xrStudy.actions()). */
export function normalAction(a: unknown): AppAction | null {
  const x = a as Record<string, unknown> | null;
  if (!x || typeof x !== "object" || typeof x.name !== "string" || !/^[A-Za-z0-9_.-]{1,60}$/.test(x.name)) return null;
  return {
    name: x.name,
    ...(typeof x.description === "string" ? { description: x.description.slice(0, 500) } : {}),
    ...(x.params && typeof x.params === "object" && !Array.isArray(x.params) ? { params: x.params as Record<string, unknown> } : {}),
    ...(typeof x.scored === "boolean" ? { scored: x.scored } : {}),
  };
}
/** What the WebXR runtime provides with this app: its own screenshots plus what workspace.json → app declares. */
export function webxrCapabilities(manifest: WorkspaceManifest): string[] {
  const declared = manifest.app?.capabilities;
  const list = Array.isArray(declared) ? declared.filter((c): c is string => typeof c === "string") : WEBXR_BASIC_CAPABILITIES;
  return [...new Set(["screenshot", ...list, ...(appActions(manifest).length ? ["actions"] : [])])];
}
/** Action names the WebXR runtime records in the trace with this app's capabilities and actions. */
export function webxrActionNames(manifest: WorkspaceManifest): string[] {
  const caps = webxrCapabilities(manifest);
  return [
    "complete-task",
    ...(caps.includes("look") ? ["look-around"] : []),
    ...(caps.includes("pointer-xy") ? ["point"] : []),
    ...(caps.includes("pointer-select") || caps.includes("pointer-xy") ? ["select-target"] : []),
    ...appActions(manifest).map((a) => a.name),
  ];
}
/**
 * Required actions of WebXR tasks that the runtime would never record with this app: every session
 * would be a protocol deviation. Apps that list their actions only at run time (window.xrStudy.actions())
 * cannot be checked here.
 */
export function webxrActionWarnings(study: Study, agents: AgentProtocol[], manifest: WorkspaceManifest): string[] {
  const users = agents.filter((a) => a.tools.includes("xr-interact") && runtimeFor(study, a) === "webxr");
  if (!users.length) return [];
  if (!manifest.app) return [`${users.map((a) => a.id).join(", ")} use${users.length === 1 ? "s" : ""} the WebXR app, but workspace.json declares no app (app.serve, app.query).`];
  const known = webxrActionNames(manifest);
  const runtimeOnly = webxrCapabilities(manifest).includes("actions") && !appActions(manifest).length;
  const missing = new Map<string, string[]>();
  for (const id of new Set(users.flatMap((a) => a.requiredCaseIds)))
    for (const action of study.cases.find((c) => c.id === id)?.requiredActions ?? [])
      if (!known.includes(action)) missing.set(action, [...(missing.get(action) ?? []), id]);
  return [...missing].map(
    ([action, cases]) =>
      `Required action "${action}" (${cases.slice(0, 3).join(", ")}${cases.length > 3 ? ", …" : ""}) is not one the WebXR runtime records for this app (${known.join(", ")})${
        runtimeOnly ? "; the app lists its actions only at run time (window.xrStudy.actions()), so this cannot be checked here" : ""
      }. Declare it in workspace.json → app.actions, or change the task's required actions; otherwise every session is recorded as a protocol deviation.`,
  );
}

/** How long the WebXR runtime waits for a transition after an action (workspace.json → app.settleMs), in ms: default 3000, at most 30000. */
export function webxrSettleMs(manifest: WorkspaceManifest): number {
  const v = manifest.app?.settleMs;
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.min(30_000, Math.round(v)) : 3000;
}
/**
 * Animation frames per second the WebXR runtime lets the app draw between tool calls
 * (workspace.json → app.idleFps): default 0 (frames only during tool calls), at most 60 (every
 * frame, as before pacing).
 */
export function webxrIdleFps(manifest: WorkspaceManifest): number {
  const v = manifest.app?.idleFps;
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.min(60, v) : 0;
}
/** The motor-noise model of workspace.json → app.pointer as the runtime reads it (docs/runtime-adapters.md → "Motor noise"). */
export type PointerModel = { scatter: "gaussian" | "fitts"; sdPx?: number | Record<string, number>; effectiveWidthPx?: number | Record<string, number> };
/** Why workspace.json → app.pointer is not a motor-noise model the runtime can apply, or null (also null without one). */
export function webxrPointerProblem(manifest: WorkspaceManifest): string | null {
  const p = manifest.app?.pointer as Record<string, unknown> | undefined | null;
  if (p === undefined || p === null) return null;
  const px = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0) || (!!v && typeof v === "object" && !Array.isArray(v) && Object.values(v).every((x) => typeof x === "number" && Number.isFinite(x) && x >= 0));
  if (typeof p !== "object" || Array.isArray(p)) return "workspace.json → app.pointer must be an object, e.g. {\"scatter\": \"gaussian\", \"sdPx\": 4}.";
  if (p.scatter === "gaussian") return px(p.sdPx) ? null : "workspace.json → app.pointer: \"gaussian\" scatter needs sdPx, the per-axis SD in CSS pixels (a number, or one per design ID).";
  if (p.scatter === "fitts") return px(p.effectiveWidthPx) ? null : "workspace.json → app.pointer: \"fitts\" scatter needs effectiveWidthPx, the effective target width in CSS pixels (a number, or one per design ID).";
  return "workspace.json → app.pointer.scatter must be \"gaussian\" or \"fitts\".";
}
/**
 * The motor-noise model for one job, with its seed (from the job ID, so every attempt of a job
 * draws the same scatter), as job.json → webxr.pointer records it; null without a (valid) model.
 */
export function webxrPointer(manifest: WorkspaceManifest, jobId: string): (PointerModel & { seed: number }) | null {
  if (!manifest.app?.pointer || webxrPointerProblem(manifest)) return null;
  const p = manifest.app.pointer as PointerModel;
  const seed = parseInt(createHash("sha256").update(`pointer:${jobId}`).digest("hex").slice(0, 8), 16);
  return { scatter: p.scatter, ...(p.sdPx !== undefined ? { sdPx: p.sdPx } : {}), ...(p.effectiveWidthPx !== undefined ? { effectiveWidthPx: p.effectiveWidthPx } : {}), seed };
}
/**
 * Capabilities the study requires (study.json → runtime.requiredCapabilities) that the runtime of
 * an app configuration does not declare: such configurations cannot run as agents (Start refuses
 * them). One warning per runtime, naming the configurations.
 */
export function capabilityWarnings(study: Study, agents: AgentProtocol[], manifest: WorkspaceManifest, settings?: Settings): string[] {
  const required = study.runtime.requiredCapabilities ?? [];
  if (!required.length) return [];
  const byRuntime = new Map<string, string[]>();
  for (const a of agents.filter((x) => x.tools.includes("xr-interact"))) {
    const r = runtimeFor(study, a);
    byRuntime.set(r, [...(byRuntime.get(r) ?? []), a.id]);
  }
  const out: string[] = [];
  for (const [r, ids] of byRuntime) {
    const caps = r === "webxr" ? (manifest.app ? webxrCapabilities(manifest) : null) : settings ? (settings.runtimes[r]?.capabilities ?? []) : null;
    if (!caps) continue;
    const lacking = required.filter((c) => !caps.includes(c));
    if (!lacking.length) continue;
    out.push(
      r === "webxr"
        ? `The study requires ${lacking.join(", ")}, which the WebXR app does not declare (workspace.json → app.capabilities: ${caps.join(", ")}). ${ids.join(", ")} cannot run as agents until the app declares ${lacking.length === 1 ? "it" : "them"} or the study's required capabilities change.`
        : `The study requires ${lacking.join(", ")}, which ${r} in Settings does not declare. ${ids.join(", ")} cannot run as agents until it does.`,
    );
  }
  return out;
}

/** Which runtime a config needs: its own setting, else none for configs that never use the app, else the study's engine. */
export function runtimeFor(study: Study, a: Pick<AgentProtocol, "runtime" | "tools">): string {
  if (a.runtime) return a.runtime;
  if (!a.tools.includes("xr-interact")) return "none";
  return study.runtime.engine === "unreal" ? "unreal" : study.runtime.engine === "unity" ? "unity" : "webxr";
}
/**
 * Whether a runtime can run sessions on this machine, and what it provides. With `required` (the
 * study's required capabilities), a ready runtime that does not declare all of them says so in its
 * message: app configurations on it cannot start as agents.
 */
export function runtimeStatus(id: string, settings: Settings, manifest: WorkspaceManifest, required: string[] = []): RuntimeStatus {
  if (id === "none")
    return { id, label: labels.none, available: true, builtIn: true, observations: [], capabilities: [], message: "Always available." };
  const lackingNote = (caps: string[], what: string) => {
    const lacking = required.filter((c) => !caps.includes(c));
    return lacking.length ? `, but the study requires ${lacking.join(", ")}, which ${what} does not declare: app configurations cannot run as agents until it does.` : "";
  };
  if (id === "webxr") {
    const chrome = existsSync(settings.chromePath);
    const app = !!manifest.app;
    const capabilities = webxrCapabilities(manifest);
    const { maxParallel } = runtimeLimits(settings, "webxr");
    return {
      id,
      label: labels.webxr,
      available: chrome && app,
      builtIn: true,
      observations: ["mono"],
      capabilities,
      maxParallel,
      message: !app
        ? "This study has no WebXR app declared in workspace.json."
        : !chrome
        ? `Chrome not found at ${settings.chromePath}. Set the Chrome path in Settings.`
        : `${lackingNote(capabilities, "the app (workspace.json → app.capabilities)") ? `Ready${lackingNote(capabilities, "the app (workspace.json → app.capabilities)")} ` : "Ready. "}Mono screenshots only: WebXR on a desktop page provides no stereo pair. Chrome renders the app in software on this computer's CPU: at most ${maxParallel} WebXR ${maxParallel === 1 ? "session" : "sessions"} at the same time (Settings → Runtimes).`,
    };
  }
  const r = settings.runtimes[id];
  const configured = !!r?.command?.trim();
  // A command given as a path must exist (a program name is looked up when the session starts).
  const gone = configured && isPathCommand(r!.command!.trim()) && !existsSync(r!.command!.trim());
  const ok = configured && !gone;
  return {
    id,
    label: labels[id] ?? id,
    available: ok,
    builtIn: false,
    // Stereo only when the runtime declares it can capture a stereo pair.
    observations: r?.capabilities?.includes("stereo-capture") ? ["mono", "stereo-pair"] : ["mono"],
    capabilities: r?.capabilities ?? [],
    message: ok
      ? `Configured: ${r!.command} ${(r!.args ?? []).join(" ")}${lackingNote(r?.capabilities ?? [], "its entry in Settings") ? `. Ready${lackingNote(r?.capabilities ?? [], "its entry in Settings")}` : ""}`
      : gone
      ? `The command ${r!.command} was not found on this machine. Fix it in Settings → Runtimes (${id} command).`
      : missing[id] ?? `${id} runtime is not configured.`,
  };
}
