//! Wall-clock activity for the desktop. Only anonymous local session numbers,
//! occupations and time spans leave the database. No prompts or paths.
use std::collections::BTreeMap;

use chrono::Duration;
use dango_core::occupation::{self, Table};
use rusqlite::Connection;
use serde_json::{json, Value};

use crate::ingest::{Result, Tz};
use crate::widget::{tool_label, work_of};

const QUIET: i64 = 5 * 60_000;

#[derive(Default)]
struct Lane {
    spans: Vec<[i64; 2]>,
    tasks: Vec<Value>,
    tool: &'static str,
    job: String,
    waiting: bool,
    until: i64,
}

impl Lane {
    // Merge adjacent or overlapping activity within a session before counting
    // concurrency. Signal gaps are capped even for a subsequently closed turn.
    fn add(&mut self, start: i64, end: i64) {
        if end <= start {
            return;
        }
        if let Some(last) = self.spans.last_mut() {
            if last[1] >= start {
                last[1] = last[1].max(end);
                return;
            }
        }
        self.spans.push([start, end]);
    }
}

pub fn timeline(conn: &Connection, tz: Tz, now: i64) -> Result<Value> {
    let from = tz.ms((tz.date(now) - Duration::days(crate::widget::HISTORY_DAYS - 1))
        .and_hms_opt(0, 0, 0)
        .unwrap());
    let mut turns = conn.prepare(
        "SELECT s.rowid, s.id, s.source, t.started_at, t.ended_at,
                COALESCE(json_extract(s.state, '$.waiting_since'), 0),
                CASE WHEN t.ended_at IS NULL THEN json_extract(t.agg, '$.work') ELSE t.work END,
                json_extract(t.agg, '$.topic'), wp.profile, t.id, t.human_minutes
         FROM turns t JOIN sessions s ON t.session_id=s.id
         LEFT JOIN work_profiles wp ON wp.sid=s.id AND wp.tid=t.id
         WHERE t.started_at <= ?1 AND (t.ended_at >= ?2 OR
               (t.ended_at IS NULL AND t.id=json_extract(s.state, '$.open_turn')))
         ORDER BY t.started_at, t.rowid",
    )?;
    let mut signals = conn.prepare(
        "SELECT ts, kind='notification' FROM events
         WHERE session_id=?1 AND ts BETWEEN ?2 AND ?3 AND
            (kind IN ('tool','subagent_start','subagent_stop') OR
             (kind='notification' AND json_extract(payload,'$.notification_type')='permission_prompt'))
         ORDER BY ts, rowid"
    )?;
    let mut lanes = BTreeMap::<i64, Lane>::new();
    let mut rows = turns.query([now, from])?;
    while let Some(row) = rows.next()? {
        let key = row.get::<_, i64>(0)?;
        let sid = row.get::<_, String>(1)?;
        let start = row.get::<_, i64>(3)?;
        let end = row.get::<_, Option<i64>>(4)?;
        let waiting = end.is_none() && row.get::<_, i64>(5)? > 0;
        let lane = lanes.entry(key).or_default();
        lane.tool = tool_label(&row.get::<_, String>(2)?).0;
        let mut work = work_of(&row.get::<_, Option<String>>(6)?.unwrap_or_default());
        let topic = row.get::<_, Option<String>>(7)?;
        if end.is_none() {
            occupation::remap(&mut work, topic.as_deref());
        }
        let original = occupation::main(&work).or(topic).unwrap_or_default();
        let profile = row
            .get::<_, Option<String>>(8)?
            .and_then(|s| serde_json::from_str::<crate::worklog::Profile>(&s).ok());
        let indexed = profile.is_some();
        let profile = profile.unwrap_or_default();
        let (area, mut skills) = profile.classify(&original);
        if !indexed {
            skills = work.clone();
        }
        let tid = row.get::<_, String>(9)?;
        let reference = crate::topics::key(&sid, &tid);
        lane.job = area.clone();
        let mut turn = Lane::default();
        let mut active = Some(start);
        let mut events = signals.query(rusqlite::params![
            sid,
            start.max(from - QUIET),
            end.unwrap_or(now)
        ])?;
        while let Some(e) = events.next()? {
            let at = e.get::<_, i64>(0)?;
            if let Some(last) = active {
                turn.add(last.max(from), at.min(last + QUIET));
            }
            active = (!e.get::<_, bool>(1)?).then_some(at);
        }
        if let Some(last) = active {
            // An open tail expires on the client even if no more events arrive.
            let until = end.unwrap_or(last + QUIET).min(last + QUIET);
            turn.add(last.max(from), until);
            if end.is_none() && !waiting {
                lane.until = until;
            }
        }
        lane.waiting = waiting;
        // Blocking questions are observed intervals. Async questions allow
        // the agent to continue and therefore do not pause the clock.
        for (a, answer) in &profile.waits {
            let b = answer.unwrap_or(i64::MAX);
            if b <= *a {
                continue;
            }
            if end.is_none() && answer.is_none() {
                lane.waiting = true;
                lane.until = 0;
            }
            let mut kept = Lane::default();
            for [x, y] in turn.spans {
                kept.add(x, y.min(*a));
                kept.add(x.max(b), y);
            }
            turn = kept;
        }
        for &[a, b] in &turn.spans {
            lane.add(a, b);
        }
        lane.tasks.push(json!({
            "ref":reference, "end":end, "human_minutes":row.get::<_,f64>(10)?,
            "start":start, "spans":turn.spans, "project":profile.project,
            "area":area, "detail":profile.detail, "automated":profile.automated,
            "skills":skills, "original":work,
            "inputs":profile.inputs, "indexed":indexed
        }));
    }
    let table = Table::builtin();
    let sessions: Vec<_> = lanes
        .into_iter()
        .filter(|(_, l)| !l.tasks.is_empty() || l.waiting)
        .map(|(key, l)| {
            json!({
                "key": key, "tool": l.tool, "job": l.job, "name": if l.job=="quant" { "量化研究员" } else { table.name(&l.job) },
                "tasks": l.tasks, "spans": l.spans, "until": l.until, "waiting": l.waiting,
            })
        })
        .collect();
    Ok(json!({ "sessions": sessions, "quiet_ms": QUIET }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn timelines_keep_same_job_sessions_separate_and_pause_at_permission() {
        let c = crate::db::open_memory().unwrap();
        c.execute_batch(r#"
          INSERT INTO sessions (id, source, started_at, state) VALUES
            ('a','codex',0,'{"open_turn":"a2"}'),('b','codex',0,'{"open_turn":"b1","waiting_since":3000}');
          INSERT INTO turns (id,session_id,started_at,ended_at,task_class,scoring_version,agg) VALUES
            ('a1','a',1000,2000,'other','3.0','{}'),
            ('a2','a',2000,NULL,'other','3.0','{"topic":"swe"}'),
            ('b1','b',2000,NULL,'other','3.0','{"topic":"swe"}');
          INSERT INTO events (id,ts,source,session_id,kind,payload) VALUES
            ('p',3000,'codex','b','notification','{"notification_type":"permission_prompt"}'),
            ('r',4000,'codex','a','notification','{"notification_type":"permission_prompt"}'),
            ('t',6000,'codex','a','tool','{}'),
            ('u',400000,'codex','a','tool','{}');
        "#).unwrap();
        let tz = Tz::Fixed(chrono::FixedOffset::east_opt(0).unwrap());
        c.execute("UPDATE turns SET human_minutes=75 WHERE id='a1'", []).unwrap();
        let data = timeline(&c, tz, 401000).unwrap();
        assert_eq!(data["sessions"][0]["tasks"][0]["human_minutes"], 75.0);
        let sessions = data["sessions"].as_array().unwrap();
        assert_eq!(sessions.len(), 2);
        assert_eq!(
            sessions[0]["spans"],
            json!([[1000, 4000], [6000, 306000], [400000, 700000]])
        );
        assert_eq!(sessions[1]["spans"], json!([[2000, 3000]]));
        assert_eq!(sessions[1]["waiting"], true);
        assert_eq!(sessions[1]["until"], 0);
        assert_eq!(sessions[0]["job"], sessions[1]["job"]);
        c.execute("INSERT INTO work_profiles VALUES ('a','a2',?1)", [json!({
            "area":"quant","skills":{},"inputs":[],"waits":[[2200,2700],[401000,null]],"project":"F5"
        }).to_string()]).unwrap();
        let data = timeline(&c, tz, 402000).unwrap();
        let lane = &data["sessions"][0];
        assert_eq!(lane["waiting"], true);
        assert_eq!(lane["until"], 0);
        assert_eq!(lane["job"], "quant");
        assert_eq!(
            lane["spans"],
            json!([[1000, 2200], [2700, 4000], [6000, 306000], [400000, 401000]])
        );
        assert_eq!(lane["tasks"][1]["project"], "F5");
    }
}
