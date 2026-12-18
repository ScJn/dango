// Time is measured in local wall-clock milliseconds. Each session has sorted,
// disjoint spans from the daemon. The last span can still be running.
"use strict";

const MINUTE = 60000;
const SESSION_COLORS = ["#4284EF", "#18B28A", "#A16AE2", "#F18844", "#E56391", "#24A9CC"];
const laneColor = (lane) => SESSION_COLORS[lane.key % SESSION_COLORS.length];
const laneNumber = (lane) => "#" + String(lane.key).padStart(2, "0");

function liveTeam(model, now) {
  const sessions = model?.parallel?.sessions || [];
  const running = sessions.filter((s) => !s.waiting && s.until > now);
  const waiting = sessions.filter((s) => s.waiting);
  const jobs = new Map();
  for (const s of running) {
    if (!jobs.has(s.job)) jobs.set(s.job, { job: s.job, lanes: [] });
    jobs.get(s.job).lanes.push(s);
  }
  return { running, waiting, groups: [...jobs.values()] };
}

function parallelStats(sessions, from, now) {
  const changes = new Map();
  const lanes = [];
  const change = (at, n) => changes.set(at, (changes.get(at) || 0) + n);
  for (const session of sessions) {
    const spans = [];
    for (const [start, end] of session.spans) {
      const a = Math.max(start, from), b = Math.min(end, now);
      if (b <= a) continue;
      spans.push([a, b]);
      change(a, 1);
      change(b, -1);
    }
    if (spans.length) lanes.push({ ...session, spans });
  }
  lanes.sort((a, b) => a.spans[0][0] - b.spans[0][0]);
  let active = 0, overlap = 0, peak = 0, total = 0, n = 0, prev = from;
  const segments = [];
  // Apply simultaneous ends and starts together. No instantaneous peaks.
  for (const [at, delta] of [...changes].sort(([a], [b]) => a - b)) {
    const ms = at - prev;
    if (n && ms) {
      active += ms;
      if (n >= 2) overlap += ms;
      peak = Math.max(peak, n);
      total += ms * n;
      segments.push([prev, at, n]);
    }
    n += delta;
    prev = at;
  }
  return { lanes, segments, active, overlap, total, peak, rate: active ? overlap / active : 0, avg: active ? total / active : 0 };
}

if (typeof module !== "undefined") module.exports = { parallelStats, liveTeam };

// Reconcile idle characters with the same purposes as active desks.
function purposeOffice(m,now) {
  if (!m.boss?.windows || !m.parallel) return;
  const roles = new Map(), old = new Map((m.office || []).map(o=>[o.id,o]));
  let latest = 0;
  for (const session of m.parallel.sessions) {
    for (const task of session.tasks) {
      const id = task.area || "other";
      const since = Math.min(now,task.spans.at(-1)?.[1] ?? task.start);
      if (now - since > 86400000) continue;
      const name = id === "quant" ? L("量化研究员","Quant researcher") :
        m.occupations.find(o=>o.id===id)?.name || L("其他","Other");
      if (!roles.has(id) || roles.get(id).since < since) {
        const o = old.get(id);
        roles.set(id,{id,name,since,working:false,
          status:o?.status === "happy" ? "happy" : null,status_since:o?.status_since});
      }
      if (since > latest && m.activity) {
        latest = since;
        m.activity.job = {id,name};
      }
    }
  }
  for (const s of m.parallel.sessions) {
    const role = roles.get(s.job);
    if (role && (s.waiting || s.until > now)) {
      role.working = true;
      role.status = s.waiting ? "waiting" : old.get(s.job)?.status === "fuming" ? "fuming" : null;
    }
  }
  m.office = [...roles.values()].sort((a,b)=>b.since-a.since);
}
