// SVG figures for the analyzer. Inputs are the figure data from core/figures.ts;
// every statistic shown is computed there. Output is a standalone SVG string
// that can be saved as SVG or rendered to PNG.
type Stats = { n: number; mean: number; median: number; q1: number; q3: number; whiskerLow: number; whiskerHigh: number };
export interface Group {
  id: string;
  label: string;
  level: string;
  values: number[];
  units: string[];
  stats: Stats;
  vsChance?: { p: number | null; holm: number | null };
  /** Scored on simulated (invented) runs only: drawn dashed and hollow, label ends in "(simulated)". */
  simulated?: boolean;
}
export interface Bracket {
  a: string;
  b: string;
  test: string;
  p: number | null;
  holm: number | null;
  stars: string;
  /** Between two simulated configurations (their own Holm family): drawn dashed. */
  simulated?: boolean;
}
/** Dash pattern for everything drawn from simulated (invented) runs. */
const SIM_DASH = ' stroke-dasharray="4 3"';
/** The legend line every figure with simulated configurations carries. */
const SIMULATED_LEGEND = [
  "Dashed and hollow, “(simulated)”: invented forecasts that only test",
  "the pipeline; never tested against real configurations or human data.",
];
/** The two legend lines from y on (each short enough for the narrowest figure); height SIM_LEGEND_HEIGHT. */
const simLegend = (x: number, y: number) =>
  SIMULATED_LEGEND.map((line, i) => `<text x="${x}" y="${y + i * 13}" font-size="10" fill="#666">${esc(line)}</text>`).join("");
const SIM_LEGEND_HEIGHT = 28;
const PALETTE = ["#4C78A8", "#E6AD70", "#7EAE98", "#B392B4", "#E45756", "#72B7B2", "#9D755D", "#EECA3B", "#FF9DA6", "#739DC0", "#727D88", "#54A24B"];
const HUMAN = "#6B7280";
export function colorFor(id: string, order: string[]): string {
  if (id === "human") return HUMAN;
  const i = order.indexOf(id);
  return PALETTE[(i >= 0 ? i : [...id].reduce((s, c) => s + c.charCodeAt(0), 0)) % PALETTE.length];
}
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const fmt = (v: number, d = 2) => (Number.isFinite(v) ? v.toFixed(d) : "—");
function svg(width: number, height: number, body: string, title: string) {
  // An image with its title as name, for screen readers on the page and in saved files.
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="${esc(title)}" font-family="Inter, -apple-system, 'Segoe UI', sans-serif"><title>${esc(title)}</title><rect width="100%" height="100%" fill="#fff"/><text x="16" y="24" font-size="15" font-weight="700" fill="#1f2a24">${esc(title)}</text>${body}</svg>`;
}
/**
 * A name over lines of at most `width` characters, never cut: two configurations whose names start
 * alike must still read differently in a saved figure. A word longer than a line is split.
 */
export function wrapWords(text: string, width: number): string[] {
  const lines: string[] = [];
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const pieces = [...word].length > width ? [...word].reduce<string[]>((out, ch, i) => (i % width ? ((out[out.length - 1] += ch), out) : [...out, ch]), []) : [word];
    for (const p of pieces) {
      if (lines.length && [...(lines[lines.length - 1] + " " + p)].length <= width) lines[lines.length - 1] += " " + p;
      else lines.push(p);
    }
  }
  return lines.length ? lines : [""];
}
/** A configuration's name over lines; a simulated one keeps "(simulated)" on its own last line. */
export function labelLines(label: string, width: number): string[] {
  const marked = label.endsWith(" (simulated)");
  const lines = wrapWords(marked ? label.slice(0, -" (simulated)".length) : label, width);
  return marked ? [...lines, "(simulated)"] : lines;
}
/** Lines of text from (x, y), `step` apart. */
const textLines = (lines: string[], x: number, y: number, step: number, attrs: string) =>
  lines.map((l, k) => `<text x="${x}" y="${y + k * step}"${attrs}>${esc(l)}</text>`).join("");
/** Ticks of a log axis on round values (1, 2, 5, 10, …), not on round powers (3.98, 6.31). */
export function logTicks(lo: number, hi: number): number[] {
  for (const marks of [[1], [1, 3], [1, 2, 5], [1, 1.5, 2, 3, 5, 7]]) {
    const out: number[] = [];
    for (let e = Math.floor(Math.log10(lo)); e <= Math.ceil(Math.log10(hi)); e++)
      for (const m of marks) {
        const v = Number((m * 10 ** e).toPrecision(6));
        if (v >= lo * (1 - 1e-9) && v <= hi * (1 + 1e-9)) out.push(v);
      }
    if (out.length >= 3) return out;
  }
  // A narrow range (less than a factor of about 1.5): round values of a plain axis.
  return niceTicks(lo, hi, 4);
}
function niceTicks(lo: number, hi: number, count = 5): number[] {
  const span = hi - lo || 1;
  const step0 = span / count;
  const mag = 10 ** Math.floor(Math.log10(step0));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => span / s <= count + 1)!;
  const start = Math.ceil(lo / step) * step;
  const out: number[] = [];
  for (let v = start; v <= hi + 1e-9; v += step) out.push(Number(v.toFixed(10)));
  return out;
}
/** Gaussian kernel density for violins (Silverman bandwidth). */
function kde(values: number[], lo: number, hi: number, points = 40): [number, number][] {
  if (values.length < 3) return [];
  const n = values.length;
  const mean = values.reduce((s, v) => s + v, 0) / n;
  const sd = Math.sqrt(values.reduce((s, v) => s + (v - mean) ** 2, 0) / (n - 1)) || (hi - lo) / 20 || 1;
  const h = 1.06 * sd * n ** -0.2;
  // Cut at the lowest and highest value, so a violin never reaches past a scale's ends (rank 3 of 3, 7 of a 1–7 rating).
  const a = Math.max(lo, Math.min(...values)),
    b = Math.min(hi, Math.max(...values));
  if (!(b > a)) return [];
  return Array.from({ length: points }, (_, i) => {
    const x = a + ((b - a) * i) / (points - 1);
    const d = values.reduce((s, v) => s + Math.exp(-0.5 * ((x - v) / h) ** 2), 0) / (n * h * Math.sqrt(2 * Math.PI));
    return [x, d];
  });
}
function jitter(i: number) {
  return ((Math.sin(i * 12.9898) * 43758.5453) % 1) - 0.5;
}

interface Axis {
  lo: number;
  hi: number;
  log: boolean;
  top: number;
  bottom: number;
}
const project = (ax: Axis, v: number) => {
  const t = ax.log ? (Math.log(v) - Math.log(ax.lo)) / (Math.log(ax.hi) - Math.log(ax.lo)) : (v - ax.lo) / (ax.hi - ax.lo);
  return ax.bottom - t * (ax.bottom - ax.top);
};
function yAxis(ax: Axis, x: number, width: number, label: string, percent: boolean) {
  const ticks = ax.log ? logTicks(ax.lo, ax.hi) : niceTicks(ax.lo, ax.hi, 5);
  const lines = ticks
    .map((t) => {
      const y = project(ax, t);
      return `<line x1="${x}" x2="${x + width}" y1="${y}" y2="${y}" stroke="#eef1ec"/><text x="${x - 6}" y="${y + 4}" font-size="11" text-anchor="end" fill="#55635a">${percent ? Math.round(t * 100) : Number(t.toPrecision(3))}</text>`;
    })
    .join("");
  return `${lines}<line x1="${x}" x2="${x}" y1="${ax.top}" y2="${ax.bottom}" stroke="#1f2a24"/><text transform="translate(${x - 44},${(ax.top + ax.bottom) / 2}) rotate(-90)" font-size="12" text-anchor="middle" fill="#1f2a24">${esc(label)}</text>`;
}
/** One distribution: violin, box, whiskers, dots, mean diamond. */
function distribution(g: Group, cx: number, w: number, ax: Axis, color: string, percent: boolean, violin: boolean) {
  const s = g.stats;
  if (!s.n) return `<text x="${cx}" y="${ax.bottom - 6}" font-size="10" text-anchor="middle" fill="#888">no data</text>`;
  // Simulated groups: dashed outlines, a lighter box and hollow dots, so they never pass for real runs.
  const dash = g.simulated ? SIM_DASH : "";
  let out = "";
  if (violin) {
    const dens = kde(ax.log ? g.values.map(Math.log) : g.values, ax.log ? Math.log(ax.lo) : ax.lo, ax.log ? Math.log(ax.hi) : ax.hi);
    if (dens.length) {
      const max = Math.max(...dens.map((d) => d[1]));
      const pts = dens.map(([v, d]) => [cx + (d / max) * (w / 2), project(ax, ax.log ? Math.exp(v) : v)]);
      const back = dens.map(([v, d]) => [cx - (d / max) * (w / 2), project(ax, ax.log ? Math.exp(v) : v)]).reverse();
      out += `<path d="M${[...pts, ...back].map((p) => p.map((n) => n.toFixed(1)).join(",")).join("L")}Z" fill="${color}" fill-opacity="${g.simulated ? 0.06 : 0.16}" stroke="${color}" stroke-opacity="0.4"${dash}/>`;
    }
  }
  const bw = w * 0.42;
  out += `<line x1="${cx}" x2="${cx}" y1="${project(ax, s.whiskerLow)}" y2="${project(ax, s.whiskerHigh)}" stroke="${color}" stroke-width="1.4"${dash}/>`;
  out += `<line x1="${cx - bw / 3}" x2="${cx + bw / 3}" y1="${project(ax, s.whiskerLow)}" y2="${project(ax, s.whiskerLow)}" stroke="${color}"/><line x1="${cx - bw / 3}" x2="${cx + bw / 3}" y1="${project(ax, s.whiskerHigh)}" y2="${project(ax, s.whiskerHigh)}" stroke="${color}"/>`;
  out += `<rect x="${cx - bw / 2}" y="${project(ax, s.q3)}" width="${bw}" height="${Math.max(1, project(ax, s.q1) - project(ax, s.q3))}" fill="${color}" fill-opacity="${g.simulated ? 0.08 : 0.28}" stroke="${color}"${dash}/>`;
  out += `<line x1="${cx - bw / 2}" x2="${cx + bw / 2}" y1="${project(ax, s.median)}" y2="${project(ax, s.median)}" stroke="#111" stroke-width="1.6"/>`;
  out += g.values
    .map((v, i) => `<circle cx="${(cx + jitter(i + 1) * bw * 0.9).toFixed(1)}" cy="${project(ax, v).toFixed(1)}" r="2.6" ${g.simulated ? `fill="#fff" stroke="${color}"` : `fill="${color}" fill-opacity="0.85"`}/>`)
    .join("");
  const my = project(ax, s.mean);
  out += `<path d="M${cx},${my - 5}L${cx + 5},${my}L${cx},${my + 5}L${cx - 5},${my}Z" fill="#fff" stroke="#111" stroke-width="1.2"><title>mean ${fmt(percent ? s.mean * 100 : s.mean)}</title></path>`;
  return out;
}
function bracketLayer(brackets: Bracket[], xs: Map<string, number>, top: number) {
  const shown = brackets.filter((b) => b.stars);
  return shown
    .map((b, i) => {
      const x1 = xs.get(b.a)!,
        x2 = xs.get(b.b)!;
      const y = top - 8 - i * 14;
      return `<path d="M${x1},${y + 5}V${y}H${x2}V${y + 5}" fill="none" stroke="${b.simulated ? "#888" : "#1f2a24"}"${b.simulated ? SIM_DASH : ""}/><text x="${(x1 + x2) / 2}" y="${y - 2}" font-size="12" text-anchor="middle" fill="${b.simulated ? "#888" : "#1f2a24"}">${b.stars}<title>${b.simulated ? "Both simulated (separate Holm family): " : ""}${esc(b.test)}, Holm p = ${fmt(b.holm ?? NaN, 4)}</title></text>`;
    })
    .join("");
}

/** Agreement distributions (also population-vs-individual). */
export function agreementPlot(fig: { groups: Group[]; brackets: Bracket[]; chance: number; yLabel: string; domain?: string }, title: string, order: string[], violin = true): string {
  const n = fig.groups.length;
  const shown = fig.brackets.filter((b) => b.stars).length;
  const left = 64,
    slot = Math.max(70, Math.min(130, 760 / Math.max(1, n))),
    width = left + slot * n + 30;
  const simulated = fig.groups.some((g) => g.simulated);
  // Names wrap over as many lines as they need (about 6.3 px a character at 11 px), never cut.
  const names = fig.groups.map((g) => labelLines(g.label, Math.max(10, Math.min(20, Math.floor(slot / 6.3)))));
  const nameLines = Math.max(3, ...names.map((l) => l.length));
  const top = 50 + shown * 14 + 18,
    height = top + 300 + 104 + (nameLines - 3) * 13 + (simulated ? SIM_LEGEND_HEIGHT : 0);
  const ax: Axis = { lo: 0, hi: 1, log: false, top, bottom: top + 300 };
  let body = yAxis(ax, left, slot * n + 10, fig.yLabel, true);
  const cy = project(ax, fig.chance);
  body += `<line x1="${left}" x2="${left + slot * n + 10}" y1="${cy}" y2="${cy}" stroke="#888" stroke-dasharray="4 4"/><text x="${left + slot * n + 8}" y="${cy - 4}" font-size="10" text-anchor="end" fill="#777">chance</text>`;
  const xs = new Map<string, number>();
  fig.groups.forEach((g, i) => {
    const cx = left + slot * (i + 0.5) + 5;
    xs.set(g.id, cx);
    const color = colorFor(g.id, order);
    body += distribution(g, cx, slot * 0.8, ax, color, true, violin);
    // No mean above a configuration without runs ("no data" is drawn in its place).
    if (g.stats.n) body += `<text x="${cx}" y="${top - 6}" font-size="11" text-anchor="middle" fill="${color}">${fmt(g.stats.mean * 100, 1)}${g.vsChance?.holm != null && g.vsChance.holm < 0.05 ? " †" : ""}</text>`;
    // The whole name; a simulated group's last line is always "(simulated)".
    const lines = names[i];
    body += textLines(lines, cx, ax.bottom + 18, 13, ` font-size="11" text-anchor="middle" fill="#1f2a24"${g.simulated ? ' font-style="italic"' : ""}`);
    body += `<text x="${cx}" y="${ax.bottom + 18 + lines.length * 13}" font-size="10" text-anchor="middle" fill="#888">n=${g.stats.n}${g.units[0]?.startsWith("rep") ? " repetition(s)" : g.level === "individual" ? " people" : g.level === "population" ? " runs" : ""}</text>`;
  });
  body += bracketLayer(fig.brackets, xs, top - 14);
  const shift = simulated ? SIM_LEGEND_HEIGHT : 0;
  body += `<text x="${left}" y="${height - 22 - shift}" font-size="10" fill="#666">Above boxes: mean (%); † above chance (Wilcoxon vs 50%, Holm).</text><text x="${left}" y="${height - 8 - shift}" font-size="10" fill="#666">Brackets: * p&lt;.05, ** p&lt;.01, *** p&lt;.001 (Holm).</text>`;
  if (simulated) body += simLegend(left, height - 8 - shift + 15);
  return svg(Math.max(width, 420), height + 8, body, title);
}

/** Agent vs human for one outcome: grouped by design. */
export function agentVsHumanPlot(
  fig: { outcome: { label: string; unit: string; scale: string }; logScale: boolean; designs: { conditionId: string; label: string; groups: Group[] }[]; discrepancies: { agentId: string; conditionId: string; stars: string; test?: string; holm?: number | null }[] },
  title: string,
  order: string[],
): string {
  const all = fig.designs.flatMap((d) => d.groups.flatMap((g) => g.values)).filter(Number.isFinite);
  let lo = Math.min(...all),
    hi = Math.max(...all);
  if (fig.outcome.scale === "proportion") (lo = Math.min(lo, 0)), (hi = Math.max(hi, 1));
  if (fig.logScale) (lo = Math.max(lo * 0.85, 1e-6)), (hi *= 1.15);
  else {
    const pad = (hi - lo) * 0.08 || 1;
    lo -= pad;
    hi += pad;
  }
  const per = fig.designs[0]?.groups.length ?? 1;
  const slot = Math.max(30, Math.min(60, 560 / (per * fig.designs.length)));
  const left = 70,
    gap = 26,
    width = left + fig.designs.length * (per * slot + gap) + 20;
  const top = 64,
    ax: Axis = { lo, hi, log: fig.logScale, top, bottom: top + 290 };
  let body = yAxis(ax, left, width - left - 10, `${fig.outcome.label} (${fig.outcome.unit})`, false);
  // Design names wrap within their group (about 7 px a character at 12 px bold).
  const designNames = fig.designs.map((d) => wrapWords(d.label, Math.max(10, Math.floor((per * slot + gap - 6) / 7))));
  const designExtra = (Math.max(1, ...designNames.map((l) => l.length)) - 1) * 14;
  fig.designs.forEach((d, di) => {
    const x0 = left + 10 + di * (per * slot + gap);
    d.groups.forEach((g, gi) => {
      const cx = x0 + slot * (gi + 0.5);
      body += distribution(g, cx, slot * 0.9, ax, colorFor(g.id, order), false, g.values.length >= 5);
      const row = fig.discrepancies.find((r) => r.agentId === g.id && r.conditionId === d.conditionId);
      if (row?.stars) body += `<text x="${cx}" y="${top - 4}" font-size="15" font-weight="700" text-anchor="middle">${row.stars}${row.test ? `<title>${esc(row.test)}, Holm p = ${fmt(row.holm ?? NaN, 4)}</title>` : ""}</text>`;
    });
    body += textLines(designNames[di], x0 + (per * slot) / 2, ax.bottom + 20, 14, ` font-size="12" font-weight="600" text-anchor="middle"`);
  });
  const legend = fig.designs[0]?.groups ?? [];
  // Legend in rows that fit the figure; whole names over lines; simulated swatches are hollow and dashed.
  const figureWidth = Math.max(width, 520);
  const step = 170;
  const perRow = Math.max(1, Math.floor((figureWidth - left - 10) / step));
  let rowY = ax.bottom + 36 + designExtra;
  for (let r = 0; r < legend.length; r += perRow) {
    const row = legend.slice(r, r + perRow).map((g) => ({ g, lines: labelLines(g.label, 25) }));
    row.forEach(({ g, lines }, j) => {
      const x = left + j * step;
      body += `<rect x="${x}" y="${rowY}" width="10" height="10" ${g.simulated ? `fill="#fff" stroke="${colorFor(g.id, order)}"${SIM_DASH}` : `fill="${colorFor(g.id, order)}"`}/>`;
      body += textLines(lines, x + 14, rowY + 9, 13, ` font-size="11"${g.simulated ? ' font-style="italic"' : ""}`);
    });
    rowY += Math.max(...row.map((e) => e.lines.length)) * 13 + 3;
  }
  // As before for one row of one-line names (16 px): everything below moves down by what the names add.
  const extra = Math.max(0, rowY - (ax.bottom + 36) - 16);
  body += `<text x="${left}" y="${ax.bottom + 66 + extra}" font-size="10" fill="#666">Stars above a box: config differs from humans for that design (Wilcoxon signed-rank: paired by participant for</text><text x="${left}" y="${ax.bottom + 79 + extra}" font-size="10" fill="#666">individual configs, humans vs the mean forecast for population configs; Holm across the table).</text>`;
  const simulated = legend.some((g) => g.simulated);
  if (simulated) body += simLegend(left, ax.bottom + 93 + extra);
  return svg(figureWidth, ax.bottom + 89 + extra + (simulated ? SIM_LEGEND_HEIGHT : 0), body, title);
}

/** Correlation scatter of z-scored design means. */
export function correlationPlot(fig: { series: { id: string; label: string; simulated?: boolean; points: { human: number; agent: number }[]; pearson: number | null; spearman: number | null }[] }, title: string, order: string[]): string {
  const size = 360,
    left = 60,
    top = 44;
  const ax: Axis = { lo: -2.2, hi: 2.2, log: false, top, bottom: top + size };
  const px = (v: number) => left + ((v + 2.2) / 4.4) * size;
  let body = yAxis(ax, left, size, "Agent pattern (z)", false);
  body += `<line x1="${left}" x2="${left + size}" y1="${ax.bottom}" y2="${ax.bottom}" stroke="#1f2a24"/><text x="${left + size / 2}" y="${ax.bottom + 34}" font-size="12" text-anchor="middle">Human pattern (z)</text>`;
  [-2, -1, 0, 1, 2].forEach((t) => (body += `<text x="${px(t)}" y="${ax.bottom + 16}" font-size="11" text-anchor="middle" fill="#55635a">${t}</text>`));
  body += `<line x1="${px(-2.2)}" y1="${project(ax, -2.2)}" x2="${px(2.2)}" y2="${project(ax, 2.2)}" stroke="#bbb" stroke-dasharray="4 4"/>`;
  fig.series.forEach((s) => {
    const c = colorFor(s.id, order);
    body += s.points.map((p, i) => `<circle cx="${(px(p.human) + jitter(i) * 3).toFixed(1)}" cy="${project(ax, p.agent).toFixed(1)}" r="3.2" ${s.simulated ? `fill="#fff" stroke="${c}"${SIM_DASH.replace("4 3", "2 1.5")}` : `fill="${c}" fill-opacity="0.7"`}/>`).join("");
  });
  // Legend: each whole name over lines (about 6.6 px a character at 12 px), then its correlations.
  let y = top + 6;
  for (const s of fig.series) {
    const lines = labelLines(s.label, 36);
    body += `<rect x="${left + size + 24}" y="${y}" width="10" height="10" ${s.simulated ? `fill="#fff" stroke="${colorFor(s.id, order)}"${SIM_DASH}` : `fill="${colorFor(s.id, order)}"`}/>`;
    body += textLines(lines, left + size + 40, y + 9, 14, ` font-size="12"${s.simulated ? ' font-style="italic"' : ""}`);
    body += `<text x="${left + size + 40}" y="${y + 9 + lines.length * 14}" font-size="11" fill="#55635a">r = ${fmt(s.pearson ?? NaN)}, ρ = ${fmt(s.spearman ?? NaN)}, n = ${s.points.length}</text>`;
    y += lines.length * 14 + 20;
  }
  const simulated = fig.series.some((s) => s.simulated);
  const bottom = Math.max(ax.bottom + 48, y + 4);
  if (simulated) body += simLegend(left, bottom + 4);
  return svg(left + size + 300, bottom + (simulated ? SIM_LEGEND_HEIGHT : 0), body, title);
}

/** Participant trajectories across individual configs + Spearman heatmap (as in the paper). */
export function trajectoryPlot(
  fig: { configs: { id: string; label: string; simulated?: boolean }[]; participants: { id: string; values: (number | null)[] }[]; means: (number | null)[]; spearman: (number | null)[][] },
  title: string,
): string {
  const k = fig.configs.length;
  const left = 64,
    top = 50,
    w = Math.max(260, 110 * k),
    h = 300;
  const ax: Axis = { lo: 0.1, hi: 1, log: false, top, bottom: top + h };
  const x = (i: number) => left + 20 + (k > 1 ? (i * (w - 40)) / (k - 1) : (w - 40) / 2);
  let body = yAxis(ax, left, w, "Participant agreement (%)", true);
  const cy = project(ax, 0.5);
  body += `<line x1="${left}" x2="${left + w}" y1="${cy}" y2="${cy}" stroke="#888" stroke-dasharray="4 4"/>`;
  // A simulated configuration's column gets a dashed guide.
  fig.configs.forEach((c, i) => {
    if (c.simulated) body += `<line x1="${x(i)}" x2="${x(i)}" y1="${ax.top}" y2="${ax.bottom}" stroke="#888"${SIM_DASH}/>`;
  });
  fig.participants.forEach((p) => {
    const delta = p.values[1] != null && p.values[0] != null ? p.values[1]! - p.values[0]! : 0;
    const color = delta > 0.02 ? "#3f9b6b" : delta < -0.02 ? "#c8564b" : "#9aa1a6";
    const pts = p.values.map((v, i) => (v == null ? null : [x(i), project(ax, v)])).filter((q): q is number[] => !!q);
    if (pts.length > 1) body += `<path d="M${pts.map((q) => q.join(",")).join("L")}" fill="none" stroke="${color}" stroke-opacity="0.55"><title>${esc(p.id)}</title></path>`;
    body += pts.map((q) => `<circle cx="${q[0]}" cy="${q[1]}" r="2.4" fill="${color}" fill-opacity="0.7"/>`).join("");
  });
  const mean = fig.means.map((v, i) => (v == null ? null : [x(i), project(ax, v)])).filter((q): q is number[] => !!q);
  if (mean.length) body += `<path d="M${mean.map((q) => q.join(",")).join("L")}" fill="none" stroke="#111" stroke-width="3"/>` + mean.map((q) => `<path d="M${q[0]},${q[1] - 6}L${q[0] + 6},${q[1]}L${q[0]},${q[1] + 6}L${q[0] - 6},${q[1]}Z" fill="#111"/>`).join("");
  // Whole names under their column, over lines that fit the space between columns (about 6.3 px a character at 11 px).
  const columnNames = fig.configs.map((c) => labelLines(c.label, Math.max(10, Math.min(24, Math.floor((k > 1 ? (w - 40) / (k - 1) : w) / 6.3) - 1))));
  const below = (Math.max(1, ...columnNames.map((l) => l.length)) - 1) * 13;
  fig.configs.forEach((c, i) => (body += textLines(columnNames[i], x(i), ax.bottom + 18, 13, ` font-size="11" text-anchor="middle"${c.simulated ? ' font-style="italic"' : ""}`)));
  body += `<text x="${left}" y="${ax.bottom + 40 + below}" font-size="10" fill="#666">Each line is one participant (green: gained from the first to the second config, red: lost). Black: mean.</text>`;
  const simulated = fig.configs.some((c) => c.simulated);
  if (simulated) body += simLegend(left, ax.bottom + 54 + below);
  // heatmap: rows as tall as their whole names need (about 5.6 px a character at 10 px, 12 px a line)
  const hx = left + w + 170,
    cell = Math.min(54, 300 / Math.max(1, k));
  const rowNames = fig.configs.map((c) => labelLines(c.label, 28));
  const rowH = Math.max(cell, ...rowNames.map((l) => l.length * 12 + 6));
  const color = (r: number | null) => {
    if (r == null) return "#eee";
    const t = (r + 1) / 2;
    const lerp = (a: number, b: number) => Math.round(a + (b - a) * Math.abs(t - 0.5) * 2);
    return t >= 0.5 ? `rgb(${lerp(247, 178)},${lerp(247, 24)},${lerp(247, 43)})` : `rgb(${lerp(247, 33)},${lerp(247, 102)},${lerp(247, 172)})`;
  };
  fig.spearman.forEach((row, i) =>
    row.forEach((r, j) => {
      body += `<rect x="${hx + j * cell}" y="${top + i * rowH}" width="${cell}" height="${rowH}" fill="${color(r)}"/><text x="${hx + j * cell + cell / 2}" y="${top + i * rowH + rowH / 2 + 4}" font-size="10" text-anchor="middle" fill="${r != null && Math.abs(r) > 0.6 ? "#fff" : "#222"}">${r == null ? "" : r.toFixed(2)}</text>`;
    }),
  );
  fig.configs.forEach((c, i) => {
    const lines = rowNames[i];
    body += textLines(lines, hx - 6, top + i * rowH + rowH / 2 + 4 - ((lines.length - 1) * 12) / 2, 12, ` font-size="10" text-anchor="end"${c.simulated ? ' font-style="italic"' : ""}`);
  });
  body += `<text x="${hx}" y="${top - 10}" font-size="11">Spearman ρ between configs (columns in row order)</text>`;
  const bottom = Math.max(ax.bottom + 50 + below, top + k * rowH + 16);
  return svg(Math.max(hx + k * cell + 30, hx + 310), bottom + (simulated ? SIM_LEGEND_HEIGHT : 0), body, title);
}

/** Download helpers. */
export function downloadSvg(svgText: string, name: string) {
  const a = document.createElement("a");
  a.href = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svgText);
  a.download = name + ".svg";
  a.click();
}
export function downloadPng(svgText: string, name: string, scale = 2) {
  const img = new Image();
  const m = svgText.match(/viewBox="0 0 (\d+(?:\.\d+)?) (\d+(?:\.\d+)?)"/);
  const w = Number(m?.[1] ?? 800),
    h = Number(m?.[2] ?? 500);
  img.onload = () => {
    const canvas = document.createElement("canvas");
    canvas.width = w * scale;
    canvas.height = h * scale;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const a = document.createElement("a");
    a.href = canvas.toDataURL("image/png");
    a.download = name + ".png";
    a.click();
  };
  img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svgText);
}

/** Human data only: one distribution per design, with test brackets between designs. */
export function humanPlot(
  fig: { outcome: { label: string; unit: string; scale: string }; logScale: boolean; groups: Group[]; brackets: Bracket[]; note: string },
  title: string,
): string {
  const all = fig.groups.flatMap((g) => g.values).filter(Number.isFinite);
  let lo = all.length ? Math.min(...all) : 0,
    hi = all.length ? Math.max(...all) : 1;
  if (fig.outcome.scale === "proportion") (lo = Math.min(lo, 0)), (hi = Math.max(hi, 1));
  if (fig.logScale) (lo = Math.max(lo * 0.85, 1e-6)), (hi *= 1.15);
  else {
    const pad = (hi - lo) * 0.08 || 1;
    lo -= pad;
    hi += pad;
  }
  const n = fig.groups.length;
  const shown = fig.brackets.filter((b) => b.stars).length;
  const left = 70,
    slot = Math.max(80, Math.min(150, 700 / Math.max(1, n))),
    width = left + slot * n + 30;
  const top = 50 + shown * 14 + 18;
  const ax: Axis = { lo, hi, log: fig.logScale, top, bottom: top + 290 };
  let body = yAxis(ax, left, slot * n + 10, `${fig.outcome.label} (${fig.outcome.unit})`, false);
  const xs = new Map<string, number>();
  // Whole design names over lines (about 6.3 px a character at 11 px).
  const names = fig.groups.map((g) => wrapWords(g.label, Math.max(10, Math.floor(slot / 6.3) - 1)));
  const below = (Math.max(1, ...names.map((l) => l.length)) - 1) * 13;
  fig.groups.forEach((g, i) => {
    const cx = left + slot * (i + 0.5) + 5;
    xs.set(g.id, cx);
    const color = PALETTE[i % PALETTE.length];
    body += distribution(g, cx, slot * 0.7, ax, color, false, g.values.length >= 5);
    body += textLines(names[i], cx, ax.bottom + 18, 13, ` font-size="11" text-anchor="middle" fill="#1f2a24"`);
    body += `<text x="${cx}" y="${ax.bottom + 32 + (names[i].length - 1) * 13}" font-size="10" text-anchor="middle" fill="#888">n=${g.stats.n} people</text>`;
  });
  body += bracketLayer(fig.brackets, xs, top - 14);
  // The whole note, over lines that fit the figure (about 5.4 px a character at 10 px).
  const figureWidth = Math.max(width, 480);
  const note = wrapWords(fig.note, Math.max(60, Math.floor((figureWidth - left - 16) / 5.4)));
  body += textLines(note, left, ax.bottom + 54 + below, 13, ` font-size="10" fill="#666"`);
  body += `<text x="${left}" y="${ax.bottom + 54 + below + note.length * 13}" font-size="10" fill="#666">Brackets: * p&lt;.05, ** p&lt;.01, *** p&lt;.001 (Holm). Box: quartiles; diamond: mean; dots: participants.</text>`;
  return svg(figureWidth, ax.bottom + 67 + below + note.length * 13, body, title);
}
