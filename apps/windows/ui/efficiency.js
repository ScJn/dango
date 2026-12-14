// Human presence is represented only by confirmed inputs.
"use strict";

const openWorkItems = new Set();
let inWork = false, workPeriod = "week", workProject = "", workAxis = "topic";
let workDetail = "", workOffset = 0, workRules = false;

function workDates(now, period) {
  const date = new Date(now);
  date.setHours(0, 0, 0, 0);
  if (period === "hour") return [now - 60 * MINUTE, now];
  if (period === "week") date.setDate(date.getDate() - 6);
  if (typeof period === "number") {
    const end = new Date(period);
    end.setDate(end.getDate() + 1);
    return [period, Math.min(+end, now)];
  }
  return [+date, now];
}

function toggleWork(open) {
  const scroll = document.getElementById("scroll");
  if (open) {
    workOffset = scroll.scrollTop;
    workDetail = "";
    workPeriod = period;
    workProject = "";
    workAxis = "topic";
    topicNotice = "";
    openWorkItems.clear();
    allTopics = false;
  }
  inWork = open;
  if (open) readTopics();
  render();
  scroll.scrollTop = open ? 0 : workOffset;
  content.querySelector(open ? ".work-back" : ".work-open")?.focus({ preventScroll: true });
}

function workEntry(m) {
  const [from, now] = workDates(nowMs(), period);
  const a = workStats(m.parallel.sessions, from, now);
  const sub = L("AI 累计 ", "AI ") + esc(elapsed(a.total)) + " · " + L("后续介入 ", "Follow-ups ") + a.counts.follow;
  const btn = el(`<button class="row between work-open">
    <strong>${L("人机协作与工作主题", "AI & human activity")}</strong><span>${sub}　›</span></button>`);
  btn.onclick = () => toggleWork(true);
  content.append(btn);
}
const projectLabel = k => k === "other" ? L("其他项目", "Other") :
  k === "unindexed" ? L("未识别", "Unidentified") : k || L("全部项目", "All projects");

function workName(m, k, axis) {
  if (axis === "topic" && k === "misc") return L("零散事项","Other items");
  if (axis === "topic") return k === "pending" ? L("待归纳","Unassigned") : k.slice(2);
  const names = {
    quant: L("量化研究 · 策略分析", "Quant strategy"), fin: L("金融分析", "Market analysis"),
    swe: L("软件研发", "Engineering"), qa: L("测试验证", "Testing"),
    ops: L("系统维护", "Maintenance"), data: L("数据分析", "Data analysis"),
    web: L("网站开发", "Web development"), writer: L("内容创作", "Writing"),
    research: L("资料调研", "Research"), designer: L("设计", "Design"),
    scientist: L("科学研究", "Science"), entry: L("信息整理", "Data entry"),
  };
  if (axis === "area" && names[k]) return names[k];
  if (k === "quant") return L("量化研究员", "Quant researcher");
  if (k === "script") return L("通用脚本", "Scripting");
  return m.occupations.find(o => o.id === k)?.name || L("其他", "Other");
}

// Aligned tracks on the same time axis. The blue area is concurrency and
// the dots are messages, deliberately separate from durations.
function workTimeline(a, from, now) {
  const x = t => 358 * (t - from) / Math.max(1, now - from);
  const week = workPeriod === "week";
  const stamp = t => week ? clockLabel(t, true) : clockLabel(t);
  const hint = L("上方为同时活跃的会话数，下方每个点是一条人工输入，点击日期可查看当天", "Active sessions above, confirmed inputs below. Pick a day to inspect.");
  const bars = a.segments.map(([s,e,n]) => {
    const h = 32 * n / a.peak;
    return `<rect x="${x(s)}" y="${34-h}" width="${Math.max(.9, x(e)-x(s))}" height="${h}" rx=".6"><title>${stamp(s)}–${stamp(e)} · ${n}×</title></rect>`;
  }).join("");
  const dots = a.inputs.map(([t,k]) => `<circle cx="${x(t)}" cy="${k === "first" ? 41 : 48}" r="1.8" fill="${k === "first" ? "#129874" : "#dc893a"}"><title>${stamp(t)} · ${k === "first" ? L("发起","Start") : L("介入","Follow-up")}</title></circle>`).join("");
  const days = [];
  if (week) {
    const d = new Date(from);
    for (let i=0; i<7; i++, d.setDate(d.getDate()+1)) {
      days.push(`<button data-day="${+d}" style="left:${x(+d)/3.58}%">${d.getMonth()+1}/${d.getDate()}</button>`);
    }
  }
  return `<div class="work-time">
    <svg viewBox="-2 0 362 53" role="img" aria-label="${hint}">
      <path stroke="var(--bar)" d="M0 34H358 M0 45H358" opacity=".55"/>
      <g fill="var(--brand)">${bars}</g>${dots}
    </svg>
    <div class="row between work-labels">${week ? days.join("") : "<span>"+stamp(from)+"</span><span>"+stamp(now)+"</span>"}</div>
    <div class="row between work-legend"><span><i></i>${L("AI 并行", "Sessions")}</span>
      <span><i></i>${L("首次发起", "Starts")} <b>${a.counts.first}</b></span>
      <span><i></i>${L("后续介入", "Follow-ups")} <b>${a.counts.follow}</b></span></div>
    </div>`;
}
function taskLabel(m, t) {
  const names = {
    compare:["回测与实盘对照","Backtest vs live"], factor:["因子研究","Factors"],
    backtest:["策略回测","Backtesting"], replay:["实盘与回放","Live review"],
    strategy:["策略分析","Strategy"], orders:["盘口与逐笔分析","Order flow"],
    valuation:["财报与估值","Valuation"], limit:["涨停分析","Limit-up analysis"],
    sector:["板块与题材","Sectors"], stock:["个股研究","Stocks"],
    test:["测试与验证","Testing"], fix:["缺陷修复","Bug fixes"],
    refactor:["重构与性能","Refactoring"], feature:["功能开发","Development"],
    review:["代码阅读与审查","Code review"], cleanup:["清理与备份","Cleanup"],
    service:["服务维护","Service maintenance"], deploy:["环境部署","Deployment"],
    chart:["图表可视化","Visualization"], prepare:["数据准备","Data prep"],
    stats:["统计分析","Statistics"],
  };
  const title = names[t.detail] ? L(...names[t.detail]) : workName(m,t.area,"area");
  return (t.automated ? L("自动 · ","Auto · ") : "") + title;
}

function workGroups(m, a) {
  const choices = [["topic",L("工作主题","Topics")],["area",L("业务领域","Purpose")],["skills",L("专业技能","Skills")],["original",L("原分类","Original")]];
  const help = {
    topic: L("按具体事项归并回合，点击主题查看明细。","Select a topic to inspect its turns."),
    area: L("每轮按主要目标归类。点击分类查看会话明细。", "One purpose per turn. Select a row for details."),
    skills: L("按命令和文件改动等证据分摊每轮 AI 时间，属于估算。", "Turn time split by commands, edits and other signals."),
    original: L("按原职业权重分摊相同的 AI 时间，方便比较。", "Same AI time split using the original job weights."),
  };
  const colors = { quant:"#7757dc", fin:"#0ba087", swe:"#397de2", data:"#de902c", ops:"#db638a", research:"#409dad", qa:"#82a841" };
  const order = [...a.groups[workAxis].values()].sort((x, y) => y.ms - x.ms);
  const topics = workAxis === "topic";
  const pending = a.groups.topic.get("pending")?.tasks.length || 0;
  const size = a.groups.topic.size - Number(pending > 0);
  const named = a.tasks.length - pending;
  const showMore = topics && order.length > 7;
  const visible = showMore && !allTopics ? order.slice(0,7) : order;
  const rows = visible.map((g, i) => {
    const open = workDetail === g.id;
    const pct = g.ms * 100 / a.total;
    const turns = list => [...list].sort((a,b) => b.start - a.start).map(t =>
      `<div class="work-turn">
        <div class="row between"><b>${esc(projectLabel(t.project))} · ${esc(t.tool)} ${laneNumber(t)}</b>
        <span>${clockLabel(t.start,true)}　${esc(elapsed(t.ms))}</span></div>
        <div class="row between sec"><span>${esc(t.topic && !topics ? t.topic : taskLabel(m,t))}</span><span>${t.indexed ?
          L("输入 " + t.human + " · 后续介入 " + t.follow,"Inputs " + t.human + " · Follow-ups " + t.follow) : L("沿用原分类","Fallback")}</span></div>
      </div>`).join("");
    const nested = topics && g.items && (g.items.length > 1 || g.items[0].id !== g.id);
    const details = !open ? "" : !nested ? turns(g.tasks) : g.items.map(item =>
      `<details class="topic-leaf" data-leaf="${esc(item.id)}" ${openWorkItems.has(item.id) ? "open" : ""}>
        <summary><span>${esc(workName(m,item.id,"topic"))}</span>
          <b>${item.tasks.length}${L(" 轮"," turns")}　${esc(elapsed(item.ms))}</b></summary>
        ${turns(item.tasks)}</details>`).join("");
    return `<div class="work-group">
      <button class="work-row" data-group="${esc(g.id)}" aria-expanded="${open}">
        <span class="row between"><strong>${esc(workName(m,g.id,workAxis))}</strong>
          <span class="sec">${nested ? g.items.length+L(" 项"," items") : g.tasks.length+L(" 轮"," turns")}　${esc(elapsed(g.ms))}</span>
          <b>${pct < .1 ? "&lt;0.1" : pct.toFixed(1)}% ${open?"▴":"▾"}</b></span>
        <span class="work-bar"><i style="width:${pct}%;background:${g.id === "pending" ? "#96a1b1" : colors[g.id] || SESSION_COLORS[i%SESSION_COLORS.length]}"></i></span>
      </button>${open ? '<div class="work-list">'+details+'</div>' : ""}</div>`;
  }).join("");
  return `<div class="row between work-section"><strong>${L("时间花在哪","Where time went")}</strong><span class="sec">${L("占 AI 累计时长","Share of AI time")}</span></div>
    <div class="work-tabs">${choices.map(([id,name])=>`<button data-axis="${id}" aria-pressed="${id===workAxis}">${name}</button>`).join("")}</div>
    ${topics ? `<div class="row between topic-summary">
        <div><b>${L(size+" 个主题",size+" topics")}</b> · ${L(a.itemCount+" 个细项",a.itemCount+" items")}
          <div class="topic-count">${L("已归纳 ","Mapped ")}${named} / ${a.tasks.length} ${L("轮","turns")}</div></div>
        <button class="topic-button" data-open-topics>${L("AI 归纳","AI topics")} ›</button></div>
        <div class="work-note topic-notice" role="status">${esc(topicNotice) || (!named ? L("生成 Prompt，交给任意 AI 归纳，再粘贴返回的 JSON。","Create a prompt and import the AI response here.") : "")}</div>` :
      `<div class="work-note">${help[workAxis]}</div>`}
    ${rows || '<div class="work-empty">'+L("此范围内暂无 AI 活动", "No activity in this range")+'</div>'}
    ${showMore ? `<button data-more-topics>${allTopics ? L("收起主题","Show fewer") : L(pending ? "展开全部主题及待归纳回合" : "展开全部 "+size+" 个主题","Show all topics")}</button>` : ""}`;
}

function renderWork(m, savedScroll) {
  officeCtx = null;
  live = null;
  const sessions = m.parallel.sessions;
  if (topicEditor) return renderEditor();
  const current = nowMs();
  const projects = new Set(sessions.flatMap(s => s.tasks.map(t => t.project || "unindexed")));
  if (!projects.has(workProject)) workProject = "";
  if (typeof workPeriod === "number" && workPeriod < workDates(current,"week")[0]) workPeriod="week";
  const [from, now] = workDates(current,workPeriod);
  const a = workStats(sessions, from, now, workProject, topicLabels, topicParents);
  const periods = [["hour",L("近1小时","1h")],["today",L("今天","Today")],["week",L("近7天","7d")]];
  const people = a.inputs.length;
  const avg = people ? elapsed(a.total/people) : "—";
  const header = typeof workPeriod === "number" ? clockLabel(from,true).split(" ")[0] : L("人机协作","AI & human activity");
  const page = el(`<section class="work-page">
    <div class="row between abti-top"><button class="abti-back work-back">‹ ${L("返回","Back")}</button>
      <strong>${header}</strong><button class="round-btn" aria-label="${L("收起","Close")}">${CHEVRON}</button></div>
    <div class="row between work-filters">
      <select aria-label="${L("项目","Project")}">${["", ...[...projects].sort()].map(k =>
        `<option value="${esc(k)}" ${k===workProject?"selected":""}>${esc(projectLabel(k))}</option>`).join("")}</select>
      <div class="periods">${periods.map(([id,name]) => `<button data-range="${id}" aria-pressed="${id===workPeriod}">${name}</button>`).join("")}</div>
    </div>
    <section class="work-kpi">
      <div class="row between work-numbers">
        <div><span>${L("AI 累计", "AI time")}</span><strong>${esc(elapsed(a.total))}</strong></div>
        <div><span>${L("去重活跃","Wall time")}</span><strong>${esc(elapsed(a.active))}</strong></div>
        <div><span>${L("平均 / 峰值","Avg / peak")}</span><strong>${a.avg.toFixed(2)}× / ${a.peak}</strong></div>
      </div>
      ${workTimeline(a,from,now)}
      <div class="row between work-per"><span>${L("每次人工输入对应 AI 累计","AI time per input")} <b>${esc(avg)}</b></span>
        <button data-action="rules" aria-expanded="${workRules}">${L("口径","How it works")} ${workRules?"▴":"▾"}</button></div>
      ${workRules ? `<div class="work-note">${L("AI 时间按会话活动估算，扣除已知等待，连续 5 分钟无活动暂停。重叠会话在累计中分别计时，在活跃中只计一次。图上蓝色为并行路数，绿点为会话首次发起，橙点为其余人工输入。后续输入也可能是新任务。", "Session activity excludes known waits and pauses after 5 min of silence. Wall time merges concurrent sessions. Dots mark initial and subsequent messages, including new requests.")}<br>
        ${L("人工输入只统计可确认的 Codex 客户端消息。主题按回合归并，未归纳的时长仍计入总时长。","Only confirmed Codex messages count. Unassigned turns remain in the denominator.")}</div>` : ""}
    </section>
    ${workGroups(m,a)}
    <div class="work-note work-coverage">${L("已索引 "+a.indexed+" / "+a.turns+" 轮 · 自动任务 "+a.automated+" · 来源不明 "+a.counts.unknown,
      "Indexed "+a.indexed+"/"+a.turns+" turns · Auto "+a.automated+" · Unknown "+a.counts.unknown)}<br>
      ${L("仅含 Dango 已记录的回合。未识别的回合沿用原分类。","Unindexed turns use the original category. Times and categories are estimates.")}</div>
    </section>`);
  page.querySelector(".work-back").onclick = () => toggleWork(false);
  page.querySelector(".round-btn").onclick = () => invoke("close_panel");
  page.querySelector("select").onchange = e => { workProject = e.target.value; workDetail = ""; render(); };
  page.querySelector("[data-action=rules]").onclick = () => {workRules = !workRules; render();};
  const open = page.querySelector("[data-open-topics]");
  if (open) open.onclick = () => openEditor(a, from, now);
  const more = page.querySelector("[data-more-topics]");
  if (more) more.onclick = () => {
    allTopics = !allTopics;
    workDetail = "";
    render();
    if (!allTopics) content.querySelector(".topic-summary")?.scrollIntoView({block:"center"});
  };
  page.querySelectorAll("[data-axis],[data-range],[data-day]").forEach(b => b.onclick = () => {
    workDetail = "";
    if (b.dataset.axis) workAxis = b.dataset.axis;
    else workPeriod = b.dataset.range || Number(b.dataset.day);
    render();
  });
  page.querySelectorAll("[data-leaf]").forEach(leaf => leaf.querySelector("summary").onclick = event => {
    event.preventDefault();
    leaf.open = !leaf.open;
    if (leaf.open) openWorkItems.add(leaf.dataset.leaf);
    else openWorkItems.delete(leaf.dataset.leaf);
    fitWindow();
  });
  page.querySelectorAll("[data-group]").forEach(b => b.onclick = () => {
    const list = page.querySelector(".work-list");
    if (list) list.scrollTop = 0;
    openWorkItems.clear();
    workDetail = workDetail === b.dataset.group ? "" : b.dataset.group;
    render();
    const next = [...content.querySelectorAll("[data-group]")].find(n => n.dataset.group === b.dataset.group);
    next?.focus({preventScroll:true});
    next?.parentElement.scrollIntoView({block:"nearest"});
  });
  content.append(page);
  const list=page.querySelector(".work-list");
  if (list) list.scrollTop = savedScroll;
  fitWindow();
}
