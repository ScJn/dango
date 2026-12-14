//! A second level of grouping for the rolling week. One work item has one
//! parent. Keep this index separate from the turn assignments so merging a
//! project never destroys the item names, weights or manual edits.
use super::*;

const FILE_NAME: &str = "work-themes.json";

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Index {
    version: u32,
    by_topic: Labels,
}

fn decode(raw: &str) -> Result<Labels> {
    if raw.len() > LIMIT {
        return Err("主主题文件过大".into());
    }
    let data: Index = serde_json::from_str(raw.trim_start_matches('\u{feff}'))?;
    if data.version != 1 {
        return Err("不支持的主题版本".into());
    }
    for name in data.by_topic.keys().chain(data.by_topic.values()) {
        if name.is_empty()
            || name.trim() != name
            || name.chars().count() > 48
            || name.chars().any(|c| c.is_control() || c == '<' || c == '>')
        {
            return Err("主题需要 1–48 字的纯文本标题".into());
        }
    }
    Ok(data.by_topic)
}

pub fn read(paths: &Paths) -> Result<Labels> {
    match fs::read_to_string(paths.home.join(FILE_NAME)) {
        Ok(s) => decode(&s),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Labels::new()),
        Err(e) => Err(e.into()),
    }
}

pub fn import(paths: &Paths, raw: &str) -> Result<usize> {
    write(paths, decode(raw)?, true)
}

pub(super) fn write(paths: &Paths, mut changes: Labels, manual: bool) -> Result<usize> {
    if changes.is_empty() {
        return Ok(0);
    }
    let lock = fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(false)
        .open(paths.home.join("work-topics.lock"))?;
    lock.lock()?;
    let mut by_topic = read(paths)?;
    let known = load(paths)?.into_values().collect::<BTreeSet<_>>();
    if manual && changes.keys().any(|name| !known.contains(name)) {
        return Err("有细项未在本机记录中找到".into());
    }
    changes.retain(|name, _| known.contains(name) && (manual || !by_topic.contains_key(name)));
    let n = changes.len();
    if n > 0 {
        by_topic.extend(changes);
        let doc = serde_json::to_string_pretty(&Index {
            version: 1,
            by_topic,
        })?;
        decode(&doc)?;
        let tmp = paths.home.join("work-themes.json.tmp");
        write_private(&tmp, doc.as_bytes())?;
        fs::rename(tmp, paths.home.join(FILE_NAME))?;
    }
    Ok(n)
}

// Process frequent items first, so a new or empty installation has useful
// anchors. Exclude inactive themes from prompts even if they remain on disk.
pub(super) fn active(paths: &Paths) -> Result<Vec<String>> {
    let mut counts = BTreeMap::<String, usize>::new();
    let labels = load(paths)?;
    for key in catalog(paths, None)?.keys() {
        if let Some(t) = labels.get(key) {
            *counts.entry(t.clone()).or_default() += 1;
        }
    }
    let mut order = counts.into_iter().collect::<Vec<_>>();
    order.sort_by_key(|(_, n)| std::cmp::Reverse(*n));
    Ok(order.into_iter().map(|(name, _)| name).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn manual_themes_survive_retries_and_never_change_turn_assignments() {
        let p = Paths::at(std::env::temp_dir().join(format!(
            "dango-parents-{}-{}",
            std::process::id(),
            crate::server::now_ms()
        )));
        p.ensure().unwrap();
        let labels = Labels::from([
            (key("s", "1"), "补数超时".to_owned()),
            (key("s", "2"), "缺口排查".to_owned()),
        ]);
        merge(&p, labels.clone(), true).unwrap();
        let links = Labels::from([
            ("补数超时".into(), "行情回填".into()),
            ("缺口排查".into(), "行情回填".into()),
        ]);
        assert_eq!(write(&p, links.clone(), true).unwrap(), 2);
        let late = Labels::from([("补数超时".into(), "其他".into())]);
        assert_eq!(write(&p, late, false).unwrap(), 0);
        assert!(import(&p, r#"{"version":1,"by_topic":{"无此项":"某主题"}}"#).is_err());
        assert!(import(&p, r#"{"version":1,"by_topic":{"补数超时":"<invalid>"}}"#).is_err());
        assert_eq!(read(&p).unwrap(), links);
        assert_eq!(load(&p).unwrap(), labels);
        fs::remove_dir_all(&p.home).unwrap();
    }
}
