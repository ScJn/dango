//! Local top-level Codex signals for the activity dashboard. Only labels,
//! counts and timestamps enter the derived index. Never store a prompt,
//! command, document, project path or client message ID.
use crate::ingest::Result;
use dango_core::occupation;
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs::File;
use std::io::{BufRead, BufReader, Seek, SeekFrom};
use std::path::{Path, PathBuf};

fn project(path: &str) -> &'static str {
    let path = path.replace('\\', "/").to_lowercase();
    let parts: Vec<_> = path.split('/').collect();
    for id in ["F1", "F2", "F3", "F4", "F5", "F-Agent"] {
        if parts.iter().any(|p| p.eq_ignore_ascii_case(id)) {
            return id;
        }
    }
    if path.contains("/f/other/re/dango") {
        "Dango"
    } else if path.contains("/f/other/re") {
        "RE"
    } else {
        "other"
    }
}

fn has(s: &str, terms: &[&str]) -> bool {
    terms.iter().any(|term| s.contains(term))
}

// Explicit engineering intent wins over vocabulary in a trading codebase.
// Generic "signal", "order", "factor" and "strategy" alone aren't finance.
fn purpose(s: &str) -> &'static str {
    let lower = s.to_lowercase();
    let s = lower.as_str();
    if has(
        s,
        &[
            "单元测试",
            "集成测试",
            "回归测试",
            "冒烟测试",
            "跑测试",
            "pytest",
            "测试用例",
            "测试覆盖率",
        ],
    ) {
        return "qa";
    }
    if has(
        s,
        &[
            "修复",
            "修一下",
            "修个",
            "修好",
            "改代码",
            "改一下代码",
            "开发接口",
            "开发一个",
            "新增接口",
            "新增功能",
            "实现一个",
            "重构",
            "性能优化",
            "优化性能",
            "读取性能",
            "debug",
            "bug",
            "排查报错",
            "修正代码",
            "加个功能",
            "增加一个feature",
            "加到项目",
            "项目里加",
            "增加功能",
            "开发功能",
            "编译",
            "写个接口",
            "代码审查",
        ],
    ) {
        return "swe";
    }
    if has(s, &["项目", "程序", "界面", "仪表盘"])
        && has(s, &["加到", "加上", "修改", "增加", "补充"])
    {
        return "swe";
    }
    if has(
        s,
        &[
            "系统维护",
            "启动服务",
            "重启",
            "运维",
            "部署",
            "卸载",
            "安装",
            "环境配置",
            "服务挂",
            "磁盘空间",
            "依赖冲突",
            "备份数据库",
            "开机自启",
            "docker",
            "服务器日志",
            "清理缓存",
        ],
    ) {
        return "ops";
    }
    let market = has(
        s,
        &[
            "股票",
            "个股",
            "股价",
            "涨停",
            "跌停",
            "封单",
            "炸板",
            "打板",
            "一字板",
            "连板",
            "逐笔成交",
            "逐笔委托",
            "集合竞价",
            "竞价成交",
            "盘口",
            "撤单率",
            "龙虎榜",
            "换手率",
            "涨跌幅",
            "板块轮动",
            "市场情绪",
            "分时图",
            "k线",
            "开盘价",
            "收盘价",
            "财报",
            "市盈率",
            "股市",
            "持仓",
            "a股",
            "证券",
            "行情数据",
            "交易策略",
            "量化交易",
            "limit_up",
            "limit_tick",
            "analyze_stock",
            "order_book",
            "level2",
            "证券代码",
            "股票池",
        ],
    );
    if has(
        s,
        &[
            "回测",
            "实盘",
            "量化研究",
            "策略收益",
            "因子研究",
            "因子分析",
            "选股因子",
            "因子收益",
            "夏普比率",
            "最大回撤",
            "滑点",
            "交易策略分析",
            "backtest",
            "sharpe ratio",
            "因子有效性",
            "alpha因子",
        ],
    ) || (market
        && has(
            s,
            &[
                "策略",
                "验证",
                "收益率",
                "收益分布",
                "盈亏比",
                "胜率",
                "因子",
                "买点",
                "卖点",
                "信号",
                "预测能力",
            ],
        ))
    {
        return "quant";
    }
    if market
        || has(
            s,
            &[
                "逐笔",
                "估值分析",
                "资金流向",
                "停复牌",
                "筹码分布",
                "股东人数",
                "主力资金",
                "涨停板",
                "龙虎榜",
                "产业链分析",
                "股票题材",
                "财务分析",
            ],
        )
    {
        return "fin";
    }
    if has(
        s,
        &[
            "数据分析",
            "统计一下",
            "统计分析",
            "数据清洗",
            "数据补充",
            "数据采集",
            "数据对比",
            "可视化",
            "数据分布",
            "数据质量",
            "汇总数据",
            "数据导入",
            "数据导出",
            "房价",
            "摇号数据",
            "pandas",
            "dataframe",
        ],
    ) {
        return "data";
    }
    if has(
        s,
        &[
            "代码",
            "接口",
            "脚本",
            "程序开发",
            "软件工程",
            "项目结构",
            "源码",
            "前端",
            "数据库结构",
        ],
    ) {
        return "swe";
    }
    if has(
        s,
        &["公众号", "宣传稿", "文案", "写一篇", "润色", "撰写文章"],
    ) {
        return "writer";
    }
    ""
}

// Store a small controlled vocabulary for drill-downs, never source text.
fn detail(area: &str, text: &str) -> &'static str {
    let s = text.to_lowercase();
    let any = |words: &[&str]| has(&s, words);
    match area {
        "quant" if any(&["实盘"]) && any(&["回测", "backtest"]) => "compare",
        "quant" if any(&["因子", "factor"]) => "factor",
        "quant" if any(&["回测", "backtest"]) => "backtest",
        "quant" if any(&["实盘", "回放"]) => "replay",
        "quant" => "strategy",
        "fin" if any(&["逐笔", "盘口", "成交", "撤单", "封单", "竞价", "order_book"]) => {
            "orders"
        }
        "fin" if any(&["财报", "市盈率", "估值", "财务", "股东"]) => "valuation",
        "fin" if any(&["涨停", "连板", "打板", "炸板", "一字板"]) => "limit",
        "fin" if any(&["题材", "板块", "情绪", "产业链"]) => "sector",
        "fin" if any(&["股票", "个股", "股价", "股票池"]) => "stock",
        "qa" => "test",
        "swe" if any(&["修", "bug", "报错", "debug"]) => "fix",
        "swe" if any(&["性能", "重构"]) => "refactor",
        "swe" if any(&["功能", "增加", "新增", "开发", "feature", "加到", "实现"]) => {
            "feature"
        }
        "swe" if any(&["源码", "审查", "代码"]) => "review",
        "ops" if any(&["清理", "卸载", "备份"]) => "cleanup",
        "ops" if any(&["重启", "启动服务", "日志", "服务挂"]) => "service",
        "ops" if any(&["部署", "安装", "依赖", "配置", "docker"]) => "deploy",
        "data" if any(&["可视化", "图表"]) => "chart",
        "data" if any(&["采集", "补充", "清洗", "导入", "导出", "质量"]) => "prepare",
        "data" if any(&["统计", "分析", "分布", "对比"]) => "stats",
        _ => "",
    }
}

fn command_skill(cmd: &str) -> &'static str {
    let text = cmd.to_lowercase();
    let cmd = text.as_str();
    if has(
        cmd,
        &[
            "pytest",
            "unittest",
            "cargo test",
            "npm test",
            "go test",
            "ctest",
            "vitest",
        ],
    ) {
        return "qa";
    }
    if has(
        cmd,
        &[
            "manage.py runserver",
            "systemctl",
            "pip install",
            "docker ",
            "start-process ",
            "stop-process ",
            "restart-service",
            "npm install",
        ],
    ) {
        return "ops";
    }
    if has(
        cmd,
        &[
            "cargo build",
            "cargo check",
            "git ",
            "cmake ",
            "py_compile",
            "rg ",
            "npm run build",
            "rustfmt",
            "ruff ",
            "eslint",
        ],
    ) {
        return "swe";
    }
    if has(
        cmd,
        &[
            "backtest",
            "factor_research",
            "strategy_replay",
            "strategy_eval",
        ],
    ) {
        return "quant";
    }
    if has(
        cmd,
        &[
            "analyze_stock",
            "limit_tick",
            "analyze_limit_order",
            "stock_summary",
            "stock_topic",
        ],
    ) {
        return "fin";
    }
    if has(
        cmd,
        &[
            "pandas",
            "dataframe",
            "read_csv",
            "read_parquet",
            "groupby(",
            "duckdb",
            "select ",
            "sqlite3",
            "jupyter",
            "matplotlib",
        ],
    ) {
        return "data";
    }
    if has(cmd, &["python", "rscript"]) {
        return "script";
    }
    occupation::for_command(cmd).map(|v| v.0).unwrap_or("")
}

#[derive(Default, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct Profile {
    pub detail: String,
    pub automated: bool,
    pub project: String,
    pub area: String,
    pub inputs: Vec<(i64, String)>,
    pub skills: BTreeMap<String, f64>,
    pub waits: Vec<(i64, Option<i64>)>,
    #[serde(skip)]
    trigger: String,
}

impl Profile {
    fn vote(&mut self, skill: &str, weight: f64) {
        if !skill.is_empty() {
            *self.skills.entry(skill.to_string()).or_default() += weight;
        }
    }

    fn file(&mut self, path: &str, change: &Value) {
        let path = path.replace('\\', "/");
        let diff = change["content"]
            .as_str()
            .or_else(|| change["unified_diff"].as_str())
            .unwrap_or("");
        let (skill, _) = occupation::for_edit(&path, 1, 1);
        if skill == "writer" {
            // Machine-generated tables, separators and fenced code are not
            // prose. Don't let large reports outweigh the rest of a task.
            let mut fenced = false;
            let mut words = 0;
            for line in diff.lines() {
                if change["unified_diff"].is_string() && !line.starts_with('+') {
                    continue;
                }
                let t = line.trim_start_matches('+').trim();
                if t.starts_with("```") {
                    fenced = !fenced;
                    continue;
                }
                if !fenced
                    && t.matches('|').count() < 2
                    && t.matches('\t').count() < 2
                    && !t.starts_with("@@")
                {
                    words += occupation::word_count(t);
                }
            }
            self.vote("report", 1.0 + (words as f64 / 250.).min(3.));
        } else {
            let temp = path.to_lowercase();
            let scratch = has(
                &temp,
                &["/tmp/", "/temp/", "/scratch/", "/tmp_", "/scratch_"],
            ) || temp.starts_with("tmp_");
            self.vote(
                if scratch && skill == "swe" {
                    "script"
                } else {
                    skill
                },
                3.,
            );
        }
    }

    // Resolve contextual skills only after processing the full turn.
    pub fn classify(&self, fallback: &str) -> (String, BTreeMap<String, f64>) {
        let mut skills = self.skills.clone();
        let area = if self.area.is_empty() {
            if skills.contains_key("quant") {
                "quant"
            } else if skills.contains_key("fin") {
                "fin"
            } else {
                match (fallback, occupation::main(&skills).as_deref()) {
                    ("writer" | "swe" | "research" | "", Some("qa")) => "qa",
                    ("writer" | "swe" | "research" | "", Some("ops")) => "ops",
                    ("writer" | "swe" | "research" | "", Some("data")) => "data",
                    ("writer" | "", Some("swe" | "web")) => "swe",
                    ("", Some("research")) => "research",
                    ("", Some("report")) => "writer",
                    ("", _) => "other",
                    _ => fallback,
                }
            }
        } else {
            &self.area
        };
        for key in ["report", "script"] {
            let Some(amount) = skills.remove(key) else {
                continue;
            };
            let target = match (key, area) {
                (_, "fin" | "quant") => area,
                ("report", "swe" | "ops" | "qa" | "data" | "research") => area,
                ("report", _) => "writer",
                ("script", "swe" | "ops" | "qa" | "data") => area,
                ("script", _) => "script",
                _ => key,
            };
            *skills.entry(target.into()).or_default() += amount;
        }
        if skills.is_empty() {
            skills.insert(area.to_string(), 1.);
        }
        (area.into(), skills)
    }
}

#[derive(Default)]
struct Reader {
    sid: String,
    project: String,
    current: String,
    offset: u64,
    seen: HashSet<String>,
    turns: HashMap<String, Profile>,
    pending: HashMap<String, (String, usize)>,
    last_area: Option<(String, i64)>,
    has_input: bool,
    dirty: HashSet<String>,
}

impl Reader {
    fn observe(&mut self, event: &Value) {
        let p = &event["payload"];
        let field = |k: &str| p[k].as_str().unwrap_or("");
        if event["type"] == "session_meta" {
            if matches!(field("source"), "vscode" | "cli")
                && p["parent_thread_id"].is_null()
                && self.sid.is_empty()
            {
                self.sid = p["session_id"].as_str().unwrap_or(field("id")).to_owned();
                self.project = project(field("cwd")).into();
            }
            return;
        }
        if self.sid.is_empty() {
            return;
        }
        let Some(ts) = crate::backfill::ts_of(event) else {
            return;
        };
        let id = field("turn_id");
        if event["type"] == "response_item" {
            let call = field("call_id");
            if call.is_empty() {
                return;
            }
            if field("type") == "function_call" && field("name") == "request_user_input" {
                if let Some(turn) = self.turns.get_mut(&self.current) {
                    self.pending
                        .insert(call.into(), (self.current.clone(), turn.waits.len()));
                    turn.waits.push((ts, None));
                    self.dirty.insert(self.current.clone());
                }
            } else if field("type") == "function_call_output" {
                if let Some((tid, idx)) = self.pending.remove(call) {
                    if let Some(turn) = self.turns.get_mut(&tid) {
                        turn.waits[idx].1 = Some(ts);
                        self.dirty.insert(tid);
                    }
                }
            }
            return;
        }
        if event["type"] != "event_msg"
            || id.is_empty()
            || (!field("thread_id").is_empty() && field("thread_id") != self.sid)
        {
            return;
        }
        if field("type") == "task_started" {
            self.current = id.into();
            let t = self.turns.entry(id.into()).or_default();
            t.project = self.project.clone();
            t.trigger = p["turn_attribution"]["turn_trigger"]
                .as_str()
                .unwrap_or("")
                .to_owned();
            t.automated = t.trigger.starts_with("automation_");
            self.dirty.insert(id.into());
            return;
        }
        if field("type") != "item_completed" {
            return;
        }
        let item = &p["item"];
        let kind = item["type"].as_str().unwrap_or("");
        let t = self.turns.entry(id.into()).or_default();
        t.project = self.project.clone();
        match kind {
            "UserMessage" => {
                if field("thread_id") != self.sid {
                    return;
                }
                let client = item["client_id"].as_str().filter(|s| !s.is_empty());
                if let Some(key) = client.or_else(|| item["id"].as_str()) {
                    if !self.seen.insert(key.into()) {
                        return;
                    }
                }
                let input = match t.trigger.as_str() {
                    "composer" | "remote_ios" if client.is_some() => {
                        if self.has_input {
                            "follow"
                        } else {
                            "first"
                        }
                    }
                    s if s.starts_with("automation_") => "auto",
                    _ => "unknown",
                };
                if matches!(input, "first" | "follow") {
                    self.has_input = true;
                }
                t.inputs.push((ts, input.into()));
                let text = item["content"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(|v| v["text"].as_str())
                    .collect::<Vec<_>>()
                    .join(" ");
                if t.area.is_empty() {
                    t.area = purpose(&text).into();
                    if t.area.is_empty()
                        && text.chars().count() <= 30
                        && has(
                            &text,
                            &[
                                "继续",
                                "接着",
                                "好的",
                                "可以",
                                "再试",
                                "就这样",
                                "按你的",
                                "再跑",
                                "下一步",
                            ],
                        )
                    {
                        if let Some((area, at)) = &self.last_area {
                            if (0..=30 * 60_000).contains(&(ts - at)) {
                                t.area = area.clone();
                            }
                        }
                    }
                    if !t.area.is_empty() {
                        t.detail = detail(&t.area, &text).into();
                        self.last_area = Some((t.area.clone(), ts));
                    }
                }
            }
            "CommandExecution" => t.vote(
                command_skill(&crate::capture::command_text(&item["command"])),
                1.,
            ),
            "FileChange" if item["status"] == "completed" => {
                if let Some(files) = item["changes"].as_object() {
                    for (path, ch) in files {
                        t.file(path, ch);
                    }
                }
            }
            "WebSearch" => t.vote("research", 1.),
            "Extension" if item["kind"] == "web.search" => t.vote("research", 1.),
            "McpToolCall" if item["status"] == "completed" => {
                let name = format!(
                    "mcp__{}__{}",
                    item["server"].as_str().unwrap_or(""),
                    item["tool"].as_str().unwrap_or("")
                );
                if let Some((skill, _)) = occupation::for_tool(&name) {
                    t.vote(skill, 1.);
                }
            }
            _ => return,
        }
        self.dirty.insert(id.into());
    }

    fn read(&mut self, path: &Path) -> std::io::Result<()> {
        let mut file = File::open(path)?;
        let len = file.metadata()?.len();
        if len == self.offset {
            return Ok(());
        }
        if len < self.offset {
            *self = Self::default();
        }
        file.seek(SeekFrom::Start(self.offset))?;
        let mut buf = BufReader::new(file);
        let mut line = String::new();
        loop {
            line.clear();
            let n = buf.read_line(&mut line)?;
            if n == 0 || !line.ends_with('\n') {
                break;
            }
            self.offset += n as u64;
            if !(line.contains("\"session_meta\"")
                || line.contains("\"task_started\"")
                || line.contains("\"item_completed\"")
                || line.contains("\"request_user_input\"")
                || (!self.pending.is_empty() && line.contains("\"function_call_output\"")))
            {
                continue;
            }
            if let Ok(event) = serde_json::from_str(&line) {
                self.observe(&event);
            }
        }
        Ok(())
    }
}

// Refresh on new Codex activity. The normal ingestion and pricing tables
// remain authoritative and untouched. Missing logs fall back to their labels.
#[derive(Default)]
pub struct Index {
    files: HashMap<PathBuf, Reader>,
}
impl Index {
    pub fn update(&mut self, paths: &[PathBuf]) {
        for path in paths {
            let _ = self.files.entry(path.clone()).or_default().read(path);
        }
    }
    pub fn scan(&mut self, root: &Path) {
        let cutoff = std::time::SystemTime::now() - std::time::Duration::from_secs(8 * 86400);
        let recent = |path: &Path| {
            std::fs::metadata(path)
                .and_then(|m| m.modified())
                .is_ok_and(|t| t >= cutoff)
        };
        self.files.retain(|path, _| recent(path));
        let mut paths = crate::backfill::codex_files(root);
        paths.retain(|path| recent(path));
        self.update(&paths);
    }
    pub fn save(&mut self, conn: &Connection) -> Result<usize> {
        if self.files.values().all(|r| r.dirty.is_empty()) {
            return Ok(0);
        }
        let tx = conn.unchecked_transaction()?;
        let mut count = 0;
        {
            let mut stmt=tx.prepare("INSERT INTO work_profiles (sid,tid,profile) VALUES (?1,?2,?3)
                ON CONFLICT(sid,tid) DO UPDATE SET profile=excluded.profile WHERE profile<>excluded.profile")?;
            for reader in self.files.values() {
                for id in &reader.dirty {
                    count += stmt.execute(rusqlite::params![
                        reader.sid,
                        id,
                        serde_json::to_string(&reader.turns[id])?
                    ])?;
                }
            }
        }
        tx.commit()?;
        for reader in self.files.values_mut() {
            reader.dirty.clear();
        }
        Ok(count)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn market_context_respects_engineering_and_operations() {
        for (text, area) in [
            ("逐笔委托和涨停封单有什么特点？", "fin"),
            ("验证涨停后的策略胜率", "quant"),
            ("对比回测和实盘", "quant"),
            ("修复回测模块的报错", "swe"),
            ("给行情接口补上单元测试", "qa"),
            ("重启行情数据服务", "ops"),
            ("统计一下房价数据分布", "data"),
            ("讨论缓存策略分析和信号处理", ""),
        ] {
            assert_eq!(purpose(text), area, "{text}");
        }
        assert_eq!(command_skill("python manage.py runserver"), "ops");
        assert_eq!(command_skill("python -m pytest"), "qa");
        assert_eq!(command_skill("python strategy_replay.py"), "quant");
        assert_eq!(command_skill("python -c 'import pandas'"), "data");
    }

    #[test]
    fn market_reports_are_capped_and_technical_work_is_visible() {
        let mut p = Profile {
            area: "quant".into(),
            ..Profile::default()
        };
        p.file(
            "study.md",
            &json!({"content":"|Ticker|Date|Value|\n".repeat(2000)}),
        );
        p.file("model.py", &json!({"content":"pass"}));
        p.vote("script", 1.);
        p.vote("data", 2.);
        let (area, skills) = p.classify("writer");
        assert_eq!(area, "quant");
        assert_eq!(skills["quant"], 2.);
        assert_eq!(skills["swe"], 3.);
        assert_eq!(skills["data"], 2.);
        assert!(!skills.contains_key("writer"));
    }

    #[test]
    fn fork_only_counts_new_inputs_once_and_excludes_automation() {
        let mut r = Reader::default();
        r.observe(&json!({"type":"session_meta","payload":{"id":"new","forked_from_id":"old","source":"vscode","cwd":"C:/work/F5/private"}}));
        let mut input = |tid: &str, thread: &str, client: &str, trigger: &str| {
            let stamp = "2026-12-05T06:00:00.000Z";
            r.observe(&json!({"timestamp":stamp,"type":"event_msg","payload":{"type":"task_started","turn_id":tid,"thread_id":thread,"turn_attribution":{"turn_trigger":trigger}}}));
            r.observe(&json!({"timestamp":stamp,"type":"event_msg","payload":{"type":"item_completed","turn_id":tid,"thread_id":thread,"item":{"type":"UserMessage","client_id":client,"content":[{"text":"private 股票分析"}]}}}));
        };
        input("z", "old", "zero", "composer");
        input("a", "new", "one", "composer");
        input("a", "new", "one", "composer");
        input("b", "new", "two", "remote_ios");
        input("c", "new", "three", "automation_scheduled");
        input("d", "new", "", "composer");
        assert!(!r.turns.contains_key("z"));
        assert_eq!(r.turns["a"].inputs.len(), 1);
        for (tid, kind) in [
            ("a", "first"),
            ("b", "follow"),
            ("c", "auto"),
            ("d", "unknown"),
        ] {
            assert_eq!(r.turns[tid].inputs[0].1, kind);
        }
        assert_eq!(r.turns["a"].project, "F5");
        assert_eq!(r.turns["a"].detail, "stock");
        assert!(r.turns["c"].automated);
        assert_eq!(detail("quant", "回测和实盘"), "compare");
        let serialized = serde_json::to_string(&r.turns).unwrap();
        assert!(!serialized.contains("private") && !serialized.contains("three"));
        let conn = crate::db::open_memory().unwrap();
        let mut idx = Index::default();
        idx.files.insert("fixture".into(), r);
        assert_eq!(idx.save(&conn).unwrap(), 4);
        assert_eq!(idx.save(&conn).unwrap(), 0);
    }
}
