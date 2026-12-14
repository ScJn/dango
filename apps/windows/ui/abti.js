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
      return L(`按估算人工价值统计。至少 ${d.min_roles} 个角色各占 ${abtiPercent(d.role_share_min)} 或以上为跨界，否则为专精。“其他”不计入达标数。`,
        `Generalist needs ${d.min_roles} or more roles each worth at least ${abtiPercent(d.role_share_min)} of total value. Other is excluded.`);
  }
}

function roleBreakdown(d, crew) {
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
    range: L("工作范围", "Range"), hours: L("作息习惯 · 估算工时", "Hours · estimated"),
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
      <strong>${L("ABTI 人格详情", "ABTI breakdown")}</strong>
      <button class="round-btn" aria-label="${L("收起","Close")}">${CHEVRON}</button>
    </div>
    <div class="row abti-summary">
      <img src="art/scene/T-${esc(b.code)}.png" alt="">
      <div><strong>${esc(b.code)} · ${esc(b.name)}</strong>
      <p>${esc(b.roast)}</p>
      <span>${esc(b.since)} ${L("至今", "to date")} · ${abtiNumber(b.turns)} ${L("轮已完成", "completed turns")}</span></div>
    </div></section>`);
  page.querySelector(".abti-back").onclick = () => toggleBoss(false);
  page.querySelector(".round-btn").onclick = () => invoke("close_panel");
  for (const d of b.dims) page.append(dimensionCard(d, b.crew));
  content.append(page);
  fitWindow();
}
