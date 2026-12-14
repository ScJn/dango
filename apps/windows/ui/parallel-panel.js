// The chart uses exact spans for totals and for the pointer readout. Only
// the drawing rounds narrow peaks up to a physical pixel.
"use strict";

let period = "today", showTracks = false, chartPoint = null, trackScroll = 0;
const two = (n) => String(n).padStart(2, "0");
function clockLabel(ms, day = false) {
  const d = new Date(ms);
  return (day ? (d.getMonth()+1) + "/" + d.getDate() + " " : "") + two(d.getHours()) + ":" + two(d.getMinutes());
}
function elapsed(ms) {
  const min = Math.floor(ms / MINUTE), h = Math.floor(min / 60);
  if (min < 1) return !ms ? "0" : "<1" + L("分","m");
  return (h ? h + L("时","h") : "") + (min % 60 ? (min % 60) + L("分","m") : "");
}

function renderParallel(m) {
  const now = nowMs(), day = new Date(now);
  day.setHours(0, 0, 0, 0);
  if (period === "week") day.setDate(day.getDate() - 6);
  const from = period === "hour" ? now - 60 * MINUTE : day.getTime();
  const stats = parallelStats(m.parallel.sessions, from, now);
  const { peak, active, overlap, avg, rate, segments, lanes } = stats;
  const pct = !active ? "—" : (rate > 0 && rate < .001 ? "<0.1" : Number((100 * rate).toFixed(1))) + "%";
  const hint = L("至少两路同时运行的时长 ÷ 有会话运行的时长。同一会话只计一次，等待授权不计入。连续 " +
    m.parallel.quiet_ms / MINUTE + " 分钟没新活动就暂停计时。", "Time with 2+ sessions ÷ time with any session. Excludes approvals and pauses after " +
    m.parallel.quiet_ms / MINUTE + " minutes without activity.");
  const periods = [["hour", L("近1小时", "1h")], ["today", L("今天", "Today")], ["week", L("近7天", "7d")]];
  const card = el(`<section class="parallel">
    <div class="row between"><strong title="${hint}">${L("会话并行率", "Parallel time")} <span>ⓘ</span></strong>
      <div class="periods">${periods.map(([id,name])=>`<button data-period="${id}" aria-pressed="${id===period}">${name}</button>`).join("")}</div>
    </div>
    <div class="row meters">
      <b>${pct}</b><div>${L("并行", "Parallel")} <em>${elapsed(overlap)}</em> / ${L("活跃", "Active")} <em>${elapsed(active)}</em><br>
        ${L("峰值", "Peak")} <em>${peak}${L(" 路","")}</em>　${L("平均", "Avg")} <em>${avg.toFixed(2)}×</em></div>
    </div>
    <div class="plot"><canvas role="img" aria-label="${hint}"></canvas><div class="readout" hidden></div></div>
    <div class="row between legend-row"><span><i></i>${L("单路","Solo")} <i></i>${L("2 路及以上","2+ sessions")}</span>
      <button class="tracks-btn" aria-expanded="${showTracks}">${L("会话轨迹","Sessions")} · ${lanes.length} ${showTracks ? "▴" : "▾"}</button>
    </div>
    <div class="tracks" ${showTracks ? "" : "hidden"}></div>
  </section>`);
  content.append(card);
  card.querySelectorAll("[data-period]").forEach((btn) => btn.onclick = () => {
    period = btn.dataset.period;
    chartPoint = null;
    trackScroll = 0;
    render();
  });
  card.querySelector(".tracks-btn").onclick = () => {
    showTracks = !showTracks;
    render();
  };

  const width = 360, height = 76;
  const canvas = card.querySelector("canvas"), ctx = sharpCanvas(canvas, width, height);
  const readout = card.querySelector(".readout");
  // Zoom today to the first active hour. Leave a little context for new days.
  const start = period === "today" && active ? Math.max(from, Math.min(now - MINUTE * 30,
    Math.floor(segments[0][0] / (30 * MINUTE)) * (30 * MINUTE))) : from;
  const span = Math.max(1, now - start);
  const x = (at) => Math.min(width, Math.max(0, (at - start) / span * width));
  const base = 54, unit = 49 / Math.max(2, peak);
  const solo = isDark() ? "#586877" : "#aec1ce", multi = isDark() ? "#52dfbb" : "#0ea986";
  function paint() {
    ctx.clearRect(0, 0, width, height);
    ctx.strokeStyle = isDark() ? "#414348" : "#dfe6e8";
    ctx.lineWidth = 1;
    ctx.setLineDash([2,3]);
    for (let i = 0; i <= Math.min(6, Math.max(2, peak)); i++) {
      const y = base - i * 49 / Math.min(6, Math.max(2, peak));
      ctx.beginPath();
      ctx.moveTo(0,y); ctx.lineTo(width,y); ctx.stroke();
    }
    ctx.setLineDash([]);
    for (const [a, b, count] of segments) {
      const left = x(a), right = x(b);
      ctx.fillStyle = count === 1 ? solo : multi;
      const h = count * unit;
      ctx.fillRect(left, base - h, Math.max(1, right-left), h);
      ctx.fillStyle = "rgba(255,255,255,.48)";
      for (let k = 1; k < count && unit > 3; k++) ctx.fillRect(left, base - unit*k, right-left, 1);
    }
    ctx.font = "10.5px " + MONO;
    ctx.fillStyle = colors().secondary;
    const ticks = period === "week" ? 7 : 5;
    for (let i=0; i<ticks; i++) {
      const at = start + i / 4 * span;
      const date = new Date(start);
      date.setDate(date.getDate()+i);
      const label = period === "week" ? (date.getMonth()+1)+"/"+date.getDate() : clockLabel(at);
      const px = period === "week" ? x(date.getTime()) : x(at);
      ctx.textAlign = period === "week" ? (px > width - 34 ? "right" : "left")
        : i === 0 ? "left" : i === ticks-1 ? "right" : "center";
      ctx.fillText(label, px, 70);
    }
    if (!active) {
      ctx.textAlign = "center";
      ctx.fillText(L("这段时间还没有会话活动","No session activity yet"), width/2, 32);
    }
    readout.hidden = chartPoint === null;
    if (chartPoint !== null) {
      const at = start + Math.min(chartPoint / width, .99999999) * span;
      const here = lanes.filter((s) => s.spans.some(([a,b]) => a <= at && b > at));
      ctx.fillStyle = colors().ink;
      ctx.fillRect(chartPoint, 0, 1, base);
      readout.textContent = clockLabel(at, period === "week") + " · " + here.length + L(" 路"," running") +
        (here.length ? "  " + here.slice(0, 4).map(laneNumber).join(" ") + (here.length > 4 ? " …" : "") : "");
      readout.style.left = Math.max(0, Math.min(width - readout.offsetWidth, chartPoint - readout.offsetWidth/2)) + "px";
    }
  }
  canvas.onmousemove = (e) => {chartPoint = Math.max(0, Math.min(width, e.clientX - canvas.getBoundingClientRect().left)); paint();};
  canvas.onmouseleave = () => {chartPoint = null; paint();};
  card.onmouseleave = () => {chartPoint = null; paint();};
  paint();

  if (showTracks) {
    const tracks = card.querySelector(".tracks");
    for (const lane of lanes) {
      const row = el(`<div class="lane"><span>${laneNumber(lane)}</span><div></div><span>${elapsed(lane.spans.reduce((v,[a,b])=>v+b-a,0))}</span></div>`);
      row.title = lane.tool + " · " + laneNumber(lane);
      const bar = row.querySelector("div");
      for (const [a,b] of lane.spans) {
        const run = document.createElement("i");
        run.style.cssText = `left:${100*x(a)/width}%;width:${100*(x(b)-x(a))/width}%;background:${laneColor(lane)}`;
        run.title = row.title + " · " + clockLabel(a, period === "week") + " – " + clockLabel(b);
        bar.append(run);
      }
      tracks.append(row);
    }
    tracks.scrollTop = trackScroll;
    tracks.onscroll = () => { trackScroll = tracks.scrollTop; };
    card.append(el(`<div class="parallel-note">${hint}</div>`));
  }
}
