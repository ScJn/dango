// The dashboard and the drill-down share one Tauri panel. Keep the dashboard
// scroll position and open explanations through background widget refreshes.
"use strict";

let inBoss = false, dashboardOffset = 0;
const expandedDims = new Set();
const abtiPercent = (ratio) => Number((100 * ratio).toFixed(2)) + "%";
const abtiNumber = (n) => n.toLocaleString("en-US", { maximumFractionDigits: 0 });

function toggleBoss(open) {
  const scroll = document.getElementById("scroll");
  if (open) {
    dashboardOffset = scroll.scrollTop;
    expandedDims.clear();
  }
  inBoss = open;
  render();
  scroll.scrollTop = open ? 0 : dashboardOffset;
  content.querySelector(open ? ".abti-back" : ".boss")?.focus({preventScroll:true});
}

function bossRule(d) {
  const threshold = d.id === "range" ? "" : abtiPercent(d.threshold);
  switch (d.id) {
    case "hands_off":
      return L(`每轮调用工具至少 ${d.min_tools} 次，或使用子 Agent，就算放权。放权回合占比超过 ${threshold} 时判为 H，否则为 M。`,
        `A turn with at least ${d.min_tools} tool calls or a subagent counts as hands-off. Above ${threshold} gives H, otherwise M.`);
    case "build":
      return L(`写入操作（Write）的新增行数占全部增删行数的比例超过 ${threshold} 时判为 B，否则为 F。整文件重写也可能计入开荒。`,
        `B when Write lines exceed ${threshold} of all added and deleted lines, otherwise F. Whole-file rewrites can count as builds.`);
    case "hours": {
      const hours = [d.night_start, d.night_end].map((n) => String(n).padStart(2, "0") + ":00").join("–");
      return L(`按回合开始的本地时间划分，${hours} 算夜间。夜间估算人工工时占比超过 ${threshold} 时判为 O，否则为 L。`,
        `Turns starting at ${hours} local time count as night. Above ${threshold} of estimated human hours at night gives O, otherwise L.`);
    }
    case "range":
      if (d.humanTime) return L(`按本期已结束回合的等效人工工时计算，按业务目标归类。至少 ${d.min_roles} 个职业各占 ${abtiPercent(d.role_share_min)} 或以上为跨界。其他计入总时长，不计入达标数。`,
        `Estimated human hours by purpose for turns completed in this period. Generalist requires ${d.min_roles} roles at ≥ ${abtiPercent(d.role_share_min)} each. Other cannot qualify.`);
      return L(`按估算人工价值统计。至少 ${d.min_roles} 个角色各占 ${abtiPercent(d.role_share_min)} 或以上为跨界，否则为专精。“其他”不计入达标数。`,
        `Generalist needs ${d.min_roles} or more roles each worth at least ${abtiPercent(d.role_share_min)} of total value. Other is excluded.`);
  }
}

function roleBreakdown(d, crew) {
  if (d.humanTime) return crew.map(r => roleButton(r,d)).join("");
  return crew.map((role) => {
    const qualifies = role.id !== "other" && role.share >= d.role_share_min;
    return `<div class="abti-role ${qualifies ? "qualifies" : ""}" title="${esc(role.name)} · ${fmtUSD(role.usd)}">
      <span>${esc(role.name)} ${qualifies ? "✓" : ""}</span>
      <div><i style="width:${100 * role.share}%"></i><b style="left:${100 * d.role_share_min}%"></b></div>
      <strong>${abtiPercent(role.share)}</strong></div>`;
  }).join("");
}

function dimensionCard(d, crew) {
  const range = d.id === "range";
  const title = {
    hands_off: L("管理风格", "Delegation"), build: L("工作性质", "Work style"),
    range: L("工作范围 · 等效人工工时", "Range · human equivalent"), hours: L("作息习惯 · 估算工时", "Hours · estimated"),
  }[d.id];
  const unit = d.id === "build" ? L(" 行", " lines") : L(" 轮", " turns");
  const amount = (v) => d.id === "hours" ? (v / 60).toFixed(1) + L(" 小时", " h") : abtiNumber(v) + unit;
  const hasData = range ? crew.length > 0 : d.values[0] + d.values[1] > 0;
  const sides = d.names.map((name, i) => {
    const ratio = d.winner === i ? d.pct : 1 - d.pct;
    return `<span class="${d.winner === i ? "chosen" : ""}">${esc(d.letters[i])} ${esc(name)}
       ${!range && hasData ? `<b>${abtiPercent(ratio)}</b>` : ""}</span>`;
  });
  const meter = range
    ? `<div class="abti-cells">${Array.from({length: Math.max(d.roles, d.cells)}, (_, i) =>
      `<i class="${i < d.roles ? "filled" : ""} ${i === d.min_roles - 1 ? "cut" : ""}"></i>`).join("")}</div>`
    : `<div class="abti-track"><i style="width:${d.pct * 100}%;${d.winner ? "right" : "left"}:0"></i>
         <b style="left:${100 * (d.id === "hours" ? 1 - d.threshold : d.threshold)}%"></b></div>`;
  const numbers = range
    ? L(`${d.roles} 个角色达标 · 每个占比 ≥ ${abtiPercent(d.role_share_min)}`, `${d.roles} roles ≥ ${abtiPercent(d.role_share_min)} each`)
    : d.values.map((v) => `<span>${amount(v)}</span>`).join("");
  const open = expandedDims.has(d.id);
  const card = el(`<section class="dimension ${d.id}">
    <button class="dim-toggle" aria-expanded="${open}" aria-controls="why-${d.id}">
      <span class="row between dim-head"><strong>${title}</strong>
      <span>${range ? L("角色占比", "Role shares") : L("判定规则", "Scoring")} ${open ? "▴" : "▾"}</span></span>
      <span class="row between dim-sides">${sides.join("")}</span>
      ${hasData ? meter : ""}
      <span class="row between dim-counts">${hasData ? numbers : L("暂无可计算的记录", "No measurable activity yet")}</span>
    </button>
    <div class="dim-more" id="why-${d.id}" ${open ? "" : "hidden"}>
      ${range ? roleBreakdown(d, crew) : ""}<div>${esc(bossRule(d))}</div>
    </div></section>`);
  const toggle = card.querySelector("button");
  toggle.onclick = () => {
    const more = card.querySelector(".dim-more");
    const show = more.hidden;
    if (show) expandedDims.add(d.id); else expandedDims.delete(d.id);
    more.hidden = !show;
    toggle.setAttribute("aria-expanded", String(show));
    toggle.querySelector(".dim-head span").textContent = (range ? L("角色占比", "Role shares") : L("判定规则", "Scoring")) + (show ? " ▴" : " ▾");
    fitWindow();
    if (show) requestAnimationFrame(() => card.scrollIntoView({ block:"nearest" }));
  };
  return card;
}

function renderBoss(b) {
  officeCtx = null;
  live = null;
  const page = el(`<section class="abti">
    <div class="row between abti-top">
      <button class="abti-back">‹ ${L("返回", "Back")}</button>
      <strong>${L("ABTI 人格详情", "ABTI breakdown")} ${b.windows ? range+L(" 天","d") : ""}</strong>
      <button class="round-btn" aria-label="${L("收起","Close")}">${CHEVRON}</button>
    </div>
    <div class="row abti-summary">
      <img src="art/scene/T-${esc(b.code)}.png" alt="">
      <div><strong>${esc(b.code)} · ${esc(b.name)}</strong>
      <p>${esc(b.roast)}</p>
      <span>${esc(b.since)} ${L("至今", "to date")} · ${abtiNumber(b.turns)} ${L("轮已完成", "completed turns")}</span></div>
    </div>
    <button class="atlas-open"><strong>${L("人格图鉴","Personality guide")}</strong>
      <span>${L("看看我的故事和全部 16 型","My story and all 16 types")}　›</span></button></section>`);
  page.querySelector(".atlas-open").onclick = () => openAtlas(b.code);
  page.querySelector(".abti-back").onclick = () => toggleBoss(false);
  page.querySelector(".round-btn").onclick = () => invoke("close_panel");
  for (const d of b.dims) page.append(dimensionCard(d,b.crew));
  bindRoles(page);
  content.append(page);
  fitWindow();
}

let selectedRole = "", roleScroll = 0;
const roleName = id => workName(model,id,"role");

function roleButton(r, d) {
  const ok = r.id !== "other" && r.share >= d.role_share_min;
  return `<button class="abti-role ${ok ? "qualifies" : ""}" data-role="${esc(r.id)}">
    <span>${esc(roleName(r.id))} ${ok ? "✓" : ""}</span>
    <div><i style="width:${100*r.share}%"></i><b style="left:${100*d.role_share_min}%"></b></div>
    <span>${esc(elapsed(r.ms))}</span><strong>${abtiPercent(r.share)} ›</strong></button>`;
}

function bindRoles(parent) {
  parent.querySelectorAll("[data-role]").forEach(btn => btn.onclick = () => {
    const scroll = document.getElementById("scroll");
    roleScroll = scroll.scrollTop;
    selectedRole = btn.dataset.role;
    render();
    scroll.scrollTop = 0;
    invoke("topic_labels").then(labels => {
      topicLabels = labels || model?.topicLabels || {};
      if (selectedRole) render();
    }).catch(() => {});
  });
}

function closeRole() {
  selectedRole = "";
  render();
  document.getElementById("scroll").scrollTop = roleScroll;
}

function renderRole(b, r) {
  officeCtx = live = null;
  const ai = workStats(model.parallel.sessions, b.from, nowMs()).groups.area.get(r.id)?.ms || 0;
  const rows = [...r.tasks].sort((a,b) => b.ms - a.ms).map(t => {
    const title = topicLabels[t.ref] || taskLabel(model,t);
    return `<div class="role-task"><div class="row between"><strong>${esc(title)}</strong><b>${esc(elapsed(t.ms))}</b></div>
      <div class="sec">${clockLabel(t.start,true)} · ${esc(t.tool)} #${t.key} · ${esc(roleName(t.area))} · ${esc(projectLabel(t.project))}</div></div>`;
  });
  const page = el(`<section class="abti role-page">
    <div class="row between abti-top"><button class="abti-back">‹ ${L("返回","Back")}</button>
    <strong>${esc(roleName(r.id))} · ${range}${L(" 天","d")}</strong>
    <button class="round-btn">${CHEVRON}</button></div>
    <div class="role-summary"><strong>${L("等效人工工时","Human equivalent")} ${esc(elapsed(r.ms))} · ${abtiPercent(r.share)}</strong>
    <div>${L("全部职业","All roles")} ${esc(elapsed(b.total))} · ${L("该职业 AI 累计","Role AI time")} ${esc(elapsed(ai))}</div></div>
    <p class="work-note">${L("按本期结束的回合估算人工完成同等工作所需时间，按工时从高到低排列。AI 累计按本期活动单独统计，不参与占比。","Estimated human effort for completed turns, longest first. AI activity is measured separately and does not affect shares.")}</p>
    ${rows.join("")}</section>`);
  page.querySelector(".abti-back").onclick = closeRole;
  page.querySelector(".round-btn").onclick = () => invoke("close_panel");
  content.append(page);
  fitWindow();
}
