// Work is counted once within a session. The wall clock also merges across
// sessions. Allocation splits a turn's active milliseconds, never its value.
"use strict";

function allocate(groups, weights, task) {
  const entries = Object.entries(weights || {}).filter(([, n]) => n > 0 && Number.isFinite(n));
  if (!entries.length) entries.push(["other", 1]);
  const sum = entries.reduce((a, [, n]) => a + n, 0);
  for (const [id, n] of entries) {
    const ms = task.ms * n / sum;
    if (!groups.has(id)) groups.set(id, { id, ms: 0, tasks: [] });
    const group = groups.get(id);
    group.ms += ms;
    group.tasks.push({ ...task, ms });
  }
}

// All child items stay accessible, including unmatched items when a model
// is offline or new work arrives after the last scheduled run.
function groupWorkTopics(items, parents) {
  const grouped = new Map();
  const pending = items.get("pending");
  function add(id, child) {
    if (!grouped.has(id)) grouped.set(id, {id, ms:0, tasks:[], items:[]});
    const group = grouped.get(id);
    group.ms += child.ms;
    group.tasks.push(...child.tasks);
    group.items.push(child);
  }
  const byTime = (a,b) => b.ms-a.ms || a.id.localeCompare(b.id);
  for (const item of [...items.values()].sort(byTime)) {
    if (item === pending) continue;
    const name = item.id.slice(2);
    const parent = Object.hasOwn(parents,name) ? parents[name] : "";
    add(parent ? "t:" + parent : item.id, item);
  }
  // Reserve space for pending and for genuinely independent one-offs.
  // Do not force an unrelated item into the nearest research project.
  const slots = 15 - Number(!!pending);
  if (grouped.size > slots) {
    for (const group of [...grouped.values()].sort(byTime).slice(slots-1)) {
      grouped.delete(group.id);
      for (const child of group.items) add("misc", child);
    }
    grouped.get("misc").items.sort(byTime);
  }
  if (pending) grouped.set("pending",pending);
  return grouped;
}

function workStats(sessions, from, now, project = "", topics = {}, parents = {}) {
  const stats = typeof module === "undefined" ? parallelStats : require("./parallel.js").parallelStats;
  const groups = { topic: new Map(), area: new Map(), skills: new Map(), original: new Map() };
  const counts = { first: 0, follow: 0, auto: 0, unknown: 0 };
  const inputs = [], lanes = [], tasks = [];
  let turns = 0, indexed = 0, automated = 0;
  for (const session of sessions) {
    const spans = [];
    for (const t of session.tasks || []) {
      const key = t.project || "unindexed";
      if (project && key !== project) continue;
      let ms = 0;
      for (const [x, y] of t.spans) {
        const a = Math.max(x, from), b = Math.min(y, now);
        if (a >= b) continue;
        // Overlapping turns can be interrupted. Assign shared time to the
        // earliest turn and keep disjoint pieces for the following turns.
        let extra = b - a;
        for (let i = spans.length - 1; i >= 0 && spans[i][1] > a; i--) {
          extra -= Math.max(0, Math.min(b, spans[i][1]) - Math.max(a, spans[i][0]));
        }
        if (!extra) continue;
        ms += extra;
        let i = spans.length;
        while (i > 0 && spans[i - 1][1] >= a) i--;
        let j = i;
        while (j < spans.length && spans[j][0] <= b) j++;
        spans.splice(i, j - i, [Math.min(a, spans[i]?.[0] ?? a), Math.max(b, spans[j - 1]?.[1] ?? b)]);
      }
      let human = 0, follow = 0;
      for (const [at, kind] of t.inputs) {
        if (at < from || at > now) continue;
        counts[kind]++;
        if (kind !== "first" && kind !== "follow") continue;
        human++;
        if (kind === "follow") follow++;
        inputs.push([at, kind]);
      }
      if (!ms && !(t.start >= from && t.start <= now) && !human) continue;
      turns++;
      if (t.indexed) indexed++;
      if (t.automated) automated++;
      if (!ms) continue;
      const topic = topics[t.ref] || "";
      const task = { ms, ref:t.ref, topic, start: t.start, project: key, area: t.area, detail: t.detail, automated: t.automated, human, follow,
        key: session.key, tool: session.tool, indexed: t.indexed };
      tasks.push(task);
      // Prefix titles so a theme can never collide with an internal key.
      allocate(groups.topic, { [topic ? "t:" + topic : "pending"]: 1 }, task);
      allocate(groups.area, { [t.area || "other"]: 1 }, task);
      allocate(groups.skills, t.skills, task);
      allocate(groups.original, t.original, task);
    }
    if (spans.length) lanes.push({ key: session.key, spans });
  }
  const ai = stats(lanes, from, now);
  const itemCount = groups.topic.size - Number(groups.topic.has("pending"));
  groups.topic = groupWorkTopics(groups.topic, parents);
  return { ...ai, groups, counts, inputs, turns, indexed, automated, tasks, itemCount };
}

if (typeof module !== "undefined") module.exports = { workStats };

// Credit a finished turn once, to its business purpose. AI activity uses
// independent spans, so waits and overlap do not change human estimates.
function roleWindow(m, days, now) {
  const period = m.boss?.windows?.[days];
  if (!period || !m.parallel) return null;
  const groups = new Map();
  let total = 0;
  for (const lane of m.parallel.sessions) {
    for (const t of lane.tasks) {
      if (t.end == null || t.end < period.from || t.end > now) continue;
      // Older widget snapshots only have per-occupation minute allocations.
      const minutes = t.human_minutes ?? Object.values(t.original || {}).reduce((v,n)=>v+n,0);
      if (!Number.isFinite(minutes) || minutes <= 0) continue;
      const ms = minutes * 60000;
      const id = t.area || "other";
      allocate(groups, {[id]:1}, {...t, area:id, key:lane.key, tool:lane.tool, ms});
      total += ms;
    }
  }
  const crew = [...groups.values()].sort((x,y)=>y.ms-x.ms);
  for (const r of crew) r.share = r.ms / total;
  const dims = period.dims.map(d => ({...d}));
  // Sessions already merge overlapping turns. Count each wall-clock interval once,
  // including live activity, exactly as the parallel-time chart does.
  const stats = typeof module === "undefined" ? parallelStats : require("./parallel.js").parallelStats;
  const d = dims.find(d => d.id === "parallel");
  const result = {...m.boss, ...period, code:null, dims, crew, total};
  if (!d || !period.turns) return result;
  const {active, overlap, rate} = stats(m.parallel.sessions, period.from, now);
  if (!active) return result;
  d.values = [active - overlap, overlap];
  d.winner = Number(rate >= d.threshold);
  d.letter = d.letters[d.winner];
  d.pct = d.values[d.winner] / active;
  return {...result, ...period.variants[d.letter]};
}

if (typeof module !== "undefined") module.exports.roleWindow = roleWindow;
