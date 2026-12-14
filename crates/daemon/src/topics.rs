//! Local topic exchange. Excerpts are generated on demand or by the
//! optional Windows on-device job and never persisted by the classifier.
#[cfg(windows)]
pub mod auto;
#[cfg(windows)]
mod engine;
pub mod themes;

use crate::config::Config;
use crate::ingest::Result;
use crate::paths::{short_hash, user_home, write_private, Paths};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::io::{BufRead, BufReader};
use std::path::Path;

const FILE: &str = "work-topics.json";
const LIMIT: usize = 2 * 1024 * 1024;
pub type Labels = BTreeMap<String, String>;

pub fn key(sid: &str, tid: &str) -> String {
    short_hash(&format!("topic-v1\0{sid}\0{tid}"))
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Document {
    version: u32,
    topics: Vec<Group>,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Group {
    title: String,
    ids: Vec<String>,
}

fn parse(raw: &str) -> Result<Labels> {
    let raw = raw.trim_start_matches('\u{feff}').trim();
    if raw.len() > LIMIT {
        return Err("主题文件超过 2 MB，请分批导入".into());
    }
    let raw = raw
        .strip_prefix("```json")
        .or_else(|| raw.strip_prefix("```"))
        .and_then(|s| s.strip_suffix("```"))
        .unwrap_or(raw)
        .trim();
    let doc: Document = serde_json::from_str(raw).map_err(|e| {
        format!(
            "主题 JSON 格式有误，请检查第 {} 行的 version、topics、title 和 ids",
            e.line()
        )
    })?;
    if doc.version != 1 {
        return Err("仅支持 version 1".into());
    }
    let mut out = Labels::new();
    for g in doc.topics {
        let name = g.title.trim();
        if name.is_empty()
            || name.chars().count() > 48
            || name
                .chars()
                .any(|c| c.is_control() || matches!(c, '<' | '>'))
            || g.ids.is_empty()
        {
            return Err("每个主题需要 1–48 字的纯文本标题和至少一个回合编号".into());
        }
        for id in g.ids {
            if id.len() != 12 || !id.bytes().all(|b| b.is_ascii_hexdigit()) {
                return Err("回合编号必须是 Prompt 中的 12 位编号".into());
            }
            if out.insert(id.clone(), name.to_string()).is_some() {
                return Err(format!("回合 {id} 被分配了两次，请只保留一个主题").into());
            }
        }
    }
    Ok(out)
}

fn group(labels: Labels) -> Document {
    let mut grouped = BTreeMap::<String, Vec<String>>::new();
    for (id, title) in labels {
        grouped.entry(title).or_default().push(id);
    }
    Document {
        version: 1,
        topics: grouped
            .into_iter()
            .map(|(title, ids)| Group { title, ids })
            .collect(),
    }
}

pub fn load(paths: &Paths) -> Result<Labels> {
    match fs::read_to_string(paths.home.join(FILE)) {
        Ok(raw) => parse(&raw),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Labels::new()),
        Err(e) => Err(e.into()),
    }
}

#[derive(Clone)]
struct Turn {
    lane: i64,
    start: i64,
    project: String,
    codex: bool,
}

fn catalog(paths: &Paths, scope: Option<&[String]>) -> Result<BTreeMap<String, Turn>> {
    let data: Value = serde_json::from_slice(&fs::read(paths.home.join("widget.json"))?)?;
    let selected = scope.map(|s| s.iter().map(String::as_str).collect::<BTreeSet<_>>());
    let mut turns = BTreeMap::new();
    for lane in data["parallel"]["sessions"]
        .as_array()
        .ok_or("请先刷新仪表盘")?
    {
        for t in lane["tasks"].as_array().into_iter().flatten() {
            let Some(id) = t["ref"].as_str() else {
                continue;
            };
            if selected.as_ref().is_some_and(|s| !s.contains(id)) {
                continue;
            }
            let item = Turn {
                lane: lane["key"].as_i64().unwrap_or_default(),
                start: t["start"].as_i64().unwrap_or_default(),
                project: t["project"].as_str().unwrap_or_default().to_string(),
                codex: lane["tool"] == "Codex",
            };
            if turns.insert(id.into(), item).is_some() {
                return Err("检测到重复回合编号".into());
            }
        }
    }
    Ok(turns)
}

// Validate the whole batch before touching storage. Partial batches only
// update the named turns. An invalid batch cannot erase prior assignments.
pub fn import(paths: &Paths, raw: &str, scope: Option<&[String]>) -> Result<usize> {
    let changes = parse(raw)?;
    if changes.is_empty() {
        return Err("尚未提供可导入的主题".into());
    }
    let allowed = catalog(paths, scope)?;
    if let Some(id) = changes.keys().find(|id| !allowed.contains_key(*id)) {
        return Err(format!("回合 {id} 不在当前范围内，请核对项目、日期和编号").into());
    }
    merge(paths, changes, true)
}

fn merge(paths: &Paths, mut changes: Labels, replace: bool) -> Result<usize> {
    let lock = fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(false)
        .open(paths.home.join("work-topics.lock"))?;
    lock.lock()?;
    let mut labels = load(paths)?;
    if !replace {
        changes.retain(|id, _| !labels.contains_key(id));
    }
    let count = changes.len();
    if count == 0 {
        return Ok(0);
    }
    labels.extend(changes);
    let bytes = serde_json::to_vec_pretty(&group(labels))?;
    if bytes.len() > LIMIT {
        return Err("主题文件已超过 2 MB".into());
    }
    let tmp = paths.home.join("work-topics.json.tmp");
    write_private(&tmp, &bytes)?;
    fs::rename(tmp, paths.home.join(FILE))?;
    Ok(count)
}

// Best effort. A human can edit the preview before copying it. Never use
// command output, source code diffs, developer messages or system prompts.
fn excerpt(raw: &str, limit: usize) -> String {
    let mut text = String::new();
    let mut fenced = false;
    for line in raw.lines() {
        let line = line.trim();
        if line.starts_with("```") {
            fenced = !fenced;
            continue;
        }
        let lower = line.to_lowercase();
        if fenced
            || line.starts_with('<')
            || line.starts_with('#')
                && (lower.contains("agents.md")
                    || lower.contains("files mentioned")
                    || lower.contains("referenced chats")
                    || lower.contains("codex-clipboard"))
            || lower.contains("-----begin ")
            || lower.starts_with("info:")
            || [
                "password",
                "authorization",
                "bearer ",
                "api_key",
                "api-key",
                "apikey",
                "secret",
                "access_token",
                "sk-",
                "ghp_",
                "密码",
                "密钥",
                "令牌",
                "私钥",
                "cookie:",
            ]
            .iter()
            .any(|s| lower.contains(s))
        {
            continue;
        }
        for word in line.split_whitespace() {
            let omit = word.contains('@')
                || word.contains('\\')
                || word.contains(":/")
                || word.contains("/Users/")
                || word.contains("/home/")
                || word.contains("](")
                || word.starts_with('/')
                || word.split(|c: char| !c.is_ascii_alphanumeric()).any(|p| {
                    p.len() > 24 || (p.len() >= 10 && p.chars().all(|c| c.is_ascii_digit()))
                });
            if !text.is_empty() {
                text.push(' ');
            }
            text.extend(if omit { "[…]" } else { word }.chars().take(limit));
            if text.chars().count() >= limit {
                return text.chars().take(limit).collect();
            }
        }
    }
    text
}

#[derive(Default)]
struct Evidence {
    question: String,
    result: String,
}

fn collect(
    path: &Path,
    turns: &BTreeMap<String, Turn>,
    notes: &mut BTreeMap<String, Evidence>,
) -> std::io::Result<()> {
    let mut f = BufReader::new(fs::File::open(path)?);
    let mut line = String::new();
    let mut sid = String::new();
    loop {
        line.clear();
        if f.read_line(&mut line)? == 0 {
            break;
        }
        if !(line.contains("\"session_meta\"")
            || line.contains("\"UserMessage\"")
            || line.contains("\"task_complete\""))
        {
            continue;
        }
        let Ok(e) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        let p = &e["payload"];
        if e["type"] == "session_meta" && sid.is_empty() {
            if !matches!(p["source"].as_str(), Some("vscode" | "cli"))
                || !p["parent_thread_id"].is_null()
            {
                break;
            }
            sid = p["session_id"]
                .as_str()
                .or_else(|| p["id"].as_str())
                .unwrap_or("")
                .to_owned();
            continue;
        }
        if sid.is_empty()
            || e["type"] != "event_msg"
            || p["thread_id"].as_str().is_some_and(|s| s != sid)
        {
            continue;
        }
        let Some(tid) = p["turn_id"].as_str() else {
            continue;
        };
        let id = key(&sid, tid);
        if !turns.get(&id).is_some_and(|t| t.codex) {
            continue;
        }
        let note = notes.entry(id).or_default();
        let item = &p["item"];
        if p["type"] == "item_completed"
            && item["type"] == "UserMessage"
            && p["thread_id"] == sid
            && item["client_id"].as_str().is_some_and(|s| !s.is_empty())
        {
            for part in item["content"].as_array().into_iter().flatten() {
                let text = excerpt(part["text"].as_str().unwrap_or(""), 100);
                if !text.is_empty() && note.question.chars().count() < 100 {
                    if !note.question.is_empty() {
                        note.question.push(' ');
                    }
                    note.question
                        .extend(text.chars().take(100 - note.question.chars().count()));
                }
            }
        } else if p["type"] == "task_complete" {
            note.result = excerpt(p["last_agent_message"].as_str().unwrap_or(""), 78);
        }
    }
    Ok(())
}

fn evidence(turns: &BTreeMap<String, Turn>) -> Result<BTreeMap<String, Evidence>> {
    let root = user_home().ok_or("找不到当前用户目录")?.join(".codex");
    let mut notes = BTreeMap::new();
    let cutoff = std::time::SystemTime::now() - std::time::Duration::from_secs(8 * 86400);
    for path in crate::backfill::codex_files(&root) {
        if fs::metadata(&path)
            .and_then(|m| m.modified())
            .is_ok_and(|t| t >= cutoff)
        {
            let _ = collect(&path, turns, &mut notes);
        }
    }
    Ok(notes)
}

pub fn prompt(paths: &Paths, scope: Option<&[String]>, pending: bool) -> Result<String> {
    if !Config::load(paths).sources.codex {
        return Err("Codex 来源已关闭".into());
    }
    let mut turns = catalog(paths, scope)?;
    let labels = load(paths)?;
    let names = turns
        .keys()
        .filter_map(|id| labels.get(id))
        .collect::<BTreeSet<_>>();
    turns.retain(|id, t| t.codex && (!pending || !labels.contains_key(id)));
    if turns.is_empty() {
        return Err("此范围没有待整理的 Codex 回合".into());
    }
    let notes = evidence(&turns)?;
    let mut sorted = turns.into_iter().collect::<Vec<_>>();
    sorted.sort_by_key(|(_, t)| (t.lane, t.start));
    let rows = sorted
        .into_iter()
        .filter_map(|(id, t)| {
            let n = notes.get(&id)?;
            if n.question.is_empty() && n.result.is_empty() {
                return None;
            }
            Some(json!([id, t.lane, t.project, n.question, n.result]))
        })
        .map(|v| v.to_string())
        .collect::<Vec<_>>();
    if rows.is_empty() {
        return Err("没有可提取的 Codex 文本，请检查本地日志".into());
    }
    Ok(format!("{}\n可复用的已有主题 {}\n任务记录共 {} 轮，每行是 [回合编号,会话编号,项目,用户需求摘录,最终答复摘录]\n{}",
        include_str!("../../../docs/work-topic-prompt.txt").trim(),serde_json::to_string(&names)?,rows.len(),rows.join("\n")))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_paths() -> Paths {
        let p = Paths::at(std::env::temp_dir().join(format!(
            "dango-topic-{}-{}",
            std::process::id(),
            crate::server::now_ms()
        )));
        p.ensure().unwrap();
        p
    }

    #[test]
    fn import_is_scoped_partial_atomic_and_repeatable() {
        let paths = temp_paths();
        let (a, b) = (key("s", "1"), key("s", "2"));
        let widget = json!({"parallel":{"sessions":[{"key":7,"tool":"Codex","tasks":[{"ref":a},{"ref":b}]}]}});
        fs::write(paths.home.join("widget.json"), widget.to_string()).unwrap();
        let batch = |ids: Vec<&str>, title: &str| {
            json!({"version":1,"topics":[{"title":title,"ids":ids}]}).to_string()
        };
        let good = batch(vec![&a, &b], "并行率时间轴");
        assert!(import(&paths, &good, Some(std::slice::from_ref(&a))).is_err());
        assert!(load(&paths).unwrap().is_empty());
        assert_eq!(
            import(&paths, &format!("```json\n{good}\n```"), None).unwrap(),
            2
        );
        let update = batch(vec![&b], "回测与实盘差异");
        import(&paths, &update, None).unwrap();
        import(&paths, &update, None).unwrap();
        for bad in [
            batch(vec![&a, &a], "重复回合"),
            batch(vec![&b, "aaaaaaaaaaaa"], "范围外"),
            batch(vec![&b], "<img>"),
            batch(vec![&b], " "),
            good.replace("\"version\":1", "\"version\":2"),
            good.replace("\"version\":1", "\"version\":1,\"share\":100"),
            "{".to_owned(),
        ] {
            assert!(import(&paths, &bad, None).is_err());
        }
        assert_eq!(
            merge(
                &paths,
                BTreeMap::from([(a.clone(), "迟到的自动主题".to_string())]),
                false
            )
            .unwrap(),
            0
        );
        let labels = load(&paths).unwrap();
        assert_eq!(labels[&a], "并行率时间轴");
        assert_eq!(labels[&b], "回测与实盘差异");
        assert_eq!(labels.len(), 2);
        fs::remove_dir_all(&paths.home).unwrap();
    }

    #[test]
    fn excerpt_hides_credentials_paths_and_code() {
        let raw="开发桌宠\npassword=bad\n```rust\nfn raw(){}\n```\nC:\\Users\\private\\notes a@b.com https://sample.test E:/files/private/a";
        assert_eq!(excerpt(raw, 100), "开发桌宠 […] […] […] […]");
        assert_eq!(excerpt("你好世界", 2), "你好");
    }

    #[test]
    fn only_selected_turn_and_matching_thread_supply_evidence() {
        let path = std::env::temp_dir().join(format!(
            "dango-excerpt-{}-{}.jsonl",
            std::process::id(),
            crate::server::now_ms()
        ));
        let lines=[
            json!({"type":"session_meta","payload":{"source":"vscode","id":"s"}}),
            json!({"type":"event_msg","payload":{"turn_id":"1","type":"item_completed","thread_id":"old","item":{"type":"UserMessage","client_id":"a","content":[{"text":"ignore"}]}}}),
            json!({"type":"event_msg","payload":{"turn_id":"1","type":"item_completed","thread_id":"s","item":{"type":"UserMessage","client_id":"b","content":[{"text":"修复数据缺口"}]}}}),
            json!({"type":"event_msg","payload":{"turn_id":"1","type":"task_complete","last_agent_message":"已回填竞价快照"}}),
            json!({"type":"event_msg","payload":{"turn_id":"2","type":"task_complete","last_agent_message":"outside"}})
        ].map(|v|v.to_string()).join("\n");
        fs::write(&path, lines).unwrap();
        let r = key("s", "1");
        let scope = BTreeMap::from([(
            r.clone(),
            Turn {
                lane: 1,
                start: 0,
                project: "F5".into(),
                codex: true,
            },
        )]);
        let mut notes = BTreeMap::new();
        collect(&path, &scope, &mut notes).unwrap();
        fs::remove_file(path).unwrap();
        assert_eq!(notes.len(), 1);
        assert_eq!(notes[&r].question, "修复数据缺口");
        assert_eq!(notes[&r].result, "已回填竞价快照");
    }
}
