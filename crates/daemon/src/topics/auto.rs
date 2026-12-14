//! In-process scheduling for the Windows daemon. Runs independently of the
//! ingestion lock. Existing labels (including manual imports) always win.
use super::*;
use chrono::{DateTime, Datelike, Local, Timelike};
use std::time::Duration;

const SETTING: &str = "topic-schedule.json";
const PROGRESS: &str = "topic-progress.json";
const HOUR: i64 = 3_600_000;

#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
struct Progress {
    last_ok: i64,
    last_try: i64,
    updated: usize,
    retry_at: i64,
}

fn schedule(paths: &Paths) -> String {
    fs::read_to_string(paths.home.join(SETTING))
        .ok()
        .and_then(|s| serde_json::from_str::<String>(&s).ok())
        .filter(|m| matches!(m.as_str(), "6h" | "daily" | "weekly"))
        .unwrap_or_else(|| "off".into())
}

fn progress(paths: &Paths) -> Progress {
    fs::read(paths.home.join(PROGRESS))
        .ok()
        .and_then(|s| serde_json::from_slice(&s).ok())
        .unwrap_or_default()
}

fn save(paths: &Paths, file: &str, data: &impl Serialize) -> Result<()> {
    let tmp = paths
        .home
        .join(format!("{file}.{}.tmp", std::process::id()));
    write_private(&tmp, &serde_json::to_vec(data)?)?;
    fs::rename(tmp, paths.home.join(file))?;
    Ok(())
}

pub fn settings(paths: &Paths, mode: Option<&str>) -> Result<Value> {
    let available = engine::available();
    if let Some(m) = mode {
        if !matches!(m, "off" | "6h" | "daily" | "weekly") {
            return Err("请选择有效归纳周期".into());
        }
        if m != "off" && !available {
            return Err("本机未安装 Ollama 或 DeepSeek R1 8B".into());
        }
        save(paths, SETTING, &m)?;
    }
    Ok(json!({"mode":schedule(paths),"available":available,"progress":progress(paths)}))
}

// Last local calendar boundary, including a missed run while the PC slept.
// A first run catches up immediately; thereafter daily/weekly jobs run at 20:00.
fn due(mode: &str, p: &Progress, now: DateTime<Local>) -> bool {
    let ms = now.timestamp_millis();
    if mode == "off" || ms < p.retry_at {
        return false;
    }
    if mode == "6h" {
        return ms - p.last_ok >= 6 * HOUR;
    }
    let mut day = now.date_naive();
    if now.hour() < 20 {
        day -= chrono::Duration::days(1);
    }
    if mode == "weekly" {
        day -= chrono::Duration::days(day.weekday().num_days_from_sunday() as i64);
    }
    day.and_hms_opt(20, 0, 0)
        .unwrap()
        .and_local_timezone(Local)
        .earliest()
        .is_some_and(|t| p.last_ok < t.timestamp_millis())
}

pub fn spawn(paths: Paths) {
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_secs(60));
        if schedule(&paths) != "off" {
            if run(&paths).is_err() {
                eprintln!("dango: local topic job deferred");
            }
        }
    });
}

pub fn run(paths: &Paths) -> Result<usize> {
    check(paths, false)
}

pub fn now(paths: &Paths) -> Result<usize> {
    check(paths, true)
}

fn check(paths: &Paths, force: bool) -> Result<usize> {
    let lock = fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(false)
        .open(paths.home.join("topic-job.lock"))?;
    if lock.try_lock().is_err() {
        if force {
            return Err("本机归纳正在运行，请稍后查看".into());
        }
        return Ok(0);
    }
    let mode = schedule(paths);
    let mut state = progress(paths);
    let now = Local::now();
    if !force && !due(&mode, &state, now) {
        return Ok(0);
    }
    if !Config::load(paths).sources.codex {
        if force {
            return Err("Codex 来源已关闭".into());
        }
        return Ok(0);
    }
    let start = now.timestamp_millis();
    state.last_try = start;
    let outcome = process(paths, start, force && mode == "off");
    if force {
        return outcome;
    }
    if let Ok(n) = outcome {
        state.last_ok = start;
        state.updated = n;
        state.retry_at = 0;
    } else {
        state.retry_at = crate::server::now_ms() + HOUR;
    }
    save(paths, PROGRESS, &state)?;
    outcome
}

fn eligible(n: &Evidence) -> bool {
    let a = n
        .question
        .trim()
        .trim_matches(['!', '！', '。', '~', '？', '?']);
    !matches!(
        a.to_lowercase().as_str(),
        "你好" | "您好" | "hi" | "hello" | "谢谢" | "好的谢谢"
    ) && (a.chars().count() >= 5 || n.result.chars().count() >= 8)
}

fn acceptable(title: &str) -> bool {
    (4..=32).contains(&title.chars().count())
        && !matches!(
            title,
            "其他"
                | "金融分析"
                | "量化研究"
                | "量化分析"
                | "系统维护"
                | "软件开发"
                | "软件研发"
                | "数据分析"
                | "不确定"
                | "无法判断"
                | "无法确定"
                | "编程开发"
                | "工作主题"
                | "未分类任务"
                | "日常交流"
        )
        && !title.contains([
            '<', '>', '@', '\\', '/', '{', '}', '\n', '\r', '\t', '\u{0000}',
        ])
        && !title.chars().any(char::is_control)
        && excerpt(title, 48) == title
        && !title.contains("[…]")
}

fn recent(paths: &Paths, now: i64) -> Result<Vec<(String, Turn)>> {
    let db = rusqlite::Connection::open_with_flags(
        &paths.db,
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
    )?;
    let mut query=db.prepare("SELECT s.id,t.id,s.rowid,t.started_at FROM turns t JOIN sessions s ON t.session_id=s.id
        WHERE s.source='codex' AND t.ended_at BETWEEN ?1 AND ?2 ORDER BY s.rowid,t.started_at,t.rowid")?;
    // An extra day covers the previous evening when today's dashboard has
    // already rolled forward. Never ask the model about still-running work.
    let rows = query.query_map([now - 8 * 24 * HOUR, now], |r| {
        let sid: String = r.get(0)?;
        let tid: String = r.get(1)?;
        Ok((
            key(&sid, &tid),
            Turn {
                lane: r.get(2)?,
                start: r.get(3)?,
                project: String::new(),
                codex: true,
            },
        ))
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

// Give the small local model only grounded alternatives. An unrestricted
// choice among a dozen unrelated titles tends to force false matches.
#[derive(Default)]
struct Anchors(BTreeMap<String, BTreeSet<String>>);

fn terms(title: &str) -> BTreeSet<String> {
    let s = title.to_lowercase();
    let mut words = BTreeSet::new();
    for token in s
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|s| s.len() >= 3)
    {
        words.insert(token.to_owned());
    }
    let chars = s
        .chars()
        .filter(|c| c.is_alphanumeric())
        .collect::<Vec<_>>();
    for n in [2, 3, 4] {
        for window in chars.windows(n) {
            if window.iter().all(char::is_ascii) {
                continue;
            }
            let word = window.iter().collect::<String>();
            if !matches!(
                word.as_str(),
                "分析"
                    | "开发"
                    | "修复"
                    | "调试"
                    | "调整"
                    | "验证"
                    | "数据"
                    | "策略"
                    | "功能"
                    | "项目"
                    | "优化"
                    | "代码"
                    | "排查"
                    | "研究"
                    | "实现"
                    | "测试"
                    | "维护"
                    | "问题"
                    | "更新"
                    | "历史"
                    | "系统"
                    | "检查"
                    | "情况"
                    | "管理"
                    | "配置"
            ) {
                words.insert(word);
            }
        }
    }
    words
}

impl Anchors {
    fn add(&mut self, name: &str, item: &str) {
        let entry = self
            .0
            .entry(name.to_string())
            .or_insert_with(|| terms(name));
        entry.extend(terms(item));
    }

    fn candidates(&self, item: &str) -> (bool, Vec<String>) {
        let keys = terms(item);
        let mut matches = self
            .0
            .iter()
            .filter_map(|(name, set)| {
                let mut longest = 0;
                let mut score = 0;
                for word in set.intersection(&keys) {
                    let n = word.chars().count();
                    longest = longest.max(n);
                    score += n * n;
                }
                (score > 0).then_some((score, longest, name.clone()))
            })
            .collect::<Vec<_>>();
        matches.sort_by_key(|m| std::cmp::Reverse((m.0, m.1)));
        let clear = matches
            .first()
            .is_some_and(|m| m.1 >= 3 && matches.get(1).is_none_or(|next| m.0 >= 2 * next.0));
        (clear, matches.into_iter().take(4).map(|m| m.2).collect())
    }
}

fn process(paths: &Paths, now: i64, while_off: bool) -> Result<usize> {
    let paused = || (!while_off && schedule(paths) == "off") || !Config::load(paths).sources.codex;
    let ordered = recent(paths, now)?;
    let labels = load(paths)?;
    let pending = ordered
        .iter()
        .filter(|(id, _)| !labels.contains_key(id))
        .cloned()
        .collect::<BTreeMap<_, _>>();
    let mut notes = if pending.is_empty() {
        BTreeMap::new()
    } else {
        evidence(&pending)?
    };
    let mut model = None;
    let mut prior = BTreeMap::<i64, String>::new();
    let mut count = 0;
    for (id, turn) in ordered {
        if let Some(t) = labels.get(&id) {
            prior.insert(turn.lane, t.clone());
            continue;
        }
        let Some(n) = notes.remove(&id).filter(eligible) else {
            continue;
        };
        if paused() {
            return Err("归纳已暂停".into());
        }
        if model.is_none() {
            model = Some(engine::Engine::start()?);
        }
        let context = prior
            .get(&turn.lane)
            .map(String::as_str)
            .unwrap_or_default();
        let title = model.as_mut().unwrap().title(&n, context)?;
        if !acceptable(&title) {
            continue;
        }
        if paused() {
            return Err("归纳已暂停".into());
        }
        // Commit each turn separately. The OS file lock closes the race with
        // a manual import while the local model was running.
        let changed = merge(paths, BTreeMap::from([(id, title.clone())]), false)?;
        if changed > 0 {
            prior.insert(turn.lane, title);
        }
        count += changed;
    }
    // Reconcile the whole visible week even when no new turns arrived.
    // An imported detail can be new while every turn already has a label.
    let items = themes::active(paths)?;
    let mapping = themes::read(paths)?;
    let mut anchors = Anchors::default();
    for item in &items {
        if let Some(name) = mapping.get(item) {
            anchors.add(name, item);
        }
    }
    for item in items.into_iter().filter(|name| !mapping.contains_key(name)) {
        if paused() {
            return Err("归纳已暂停".into());
        }
        let (clear, choices) = anchors.candidates(&item);
        let parent = if clear {
            choices[0].clone()
        } else if choices.is_empty() {
            item.clone()
        } else {
            if model.is_none() {
                model = Some(engine::Engine::start()?);
            }
            let choice = model.as_mut().unwrap().theme(&item, &choices)?;
            if choices.contains(&choice) {
                choice
            } else {
                item.clone()
            }
        };
        if paused() {
            return Err("归纳已暂停".into());
        }
        anchors.add(&parent, &item);
        themes::write(paths, BTreeMap::from([(item, parent)]), false)?;
    }
    Ok(count)
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;
    #[test]
    fn only_relevant_parents_reach_the_model() {
        let mut a = Anchors::default();
        a.add("订单异常与对账排查", "订单金额修复");
        a.add("投放日报渲染", "报表绘图");
        assert!(a.candidates("航班价格分析").1.is_empty());
        assert!(a.candidates("修复登录问题").1.is_empty());
        assert_eq!(
            a.candidates("订单金额复核"),
            (true, vec!["订单异常与对账排查".to_string()])
        );
        assert_eq!(
            a.candidates("日报推送"),
            (false, vec!["投放日报渲染".to_string()])
        );
    }
    #[test]
    fn handles_sleep_without_duplicate_runs() {
        let at = |day, hour| Local.with_ymd_and_hms(2026, 12, day, hour, 0, 0).unwrap();
        let mut p = Progress {
            last_ok: at(12, 20).timestamp_millis(),
            ..Default::default()
        };
        assert!(!due("off", &p, at(14, 20)));
        assert!(!due("weekly", &p, at(13, 19)));
        assert!(due("weekly", &p, at(14, 9)));
        assert!(!due("daily", &p, at(13, 19)));
        assert!(due("daily", &p, at(13, 20)));
        assert!(!due("6h", &p, at(13, 1)));
        assert!(due("6h", &p, at(13, 2)));
        p.retry_at = at(14, 10).timestamp_millis();
        assert!(!due("weekly", &p, at(14, 9)));
        assert!(due("weekly", &p, at(14, 10)));
    }
    #[test]
    fn rejects_noise_and_sensitive_labels() {
        assert!(!eligible(&Evidence {
            question: "你好！".into(),
            result: "你好，有什么可以帮助你的吗".into()
        }));
        for title in [
            "",
            "金融分析",
            "secret=012345",
            "直接访问 https://example.org",
            "<b>伪造</b>",
        ] {
            assert!(!acceptable(title));
        }
        assert!(acceptable("首板逐笔回测与收益验证"));
    }
}
