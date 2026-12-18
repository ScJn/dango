// The corner pet (main.swift PetView, theme.swift drawCard): just the 团子,
// in the job at hand and its state; a dark pill above it now and then —
// news, a settled turn, or today's total while the pointer is on it.
// Click: the panel. Drag: move it. Right-click: the menu.
"use strict";

const W = 230, H = 140;
/// theme.swift cardRect, y down.
const BOX = { x: (W - 84) / 2, y: H - 10 - 74, w: 84, h: 74 };

const canvas = document.getElementById("pet");
const ctx = sharpCanvas(canvas, W, H);
if (QUERY.get("backdrop") === "1") document.body.classList.add("backdrop");

let model = null;
let lastTurnAt = 0;
let receipts = [];
let flash = { text: QUERY.get("flash") || "", until: QUERY.has("flash") ? Infinity : -1 };
let hovering = QUERY.get("hover") === "1";

function showFlash(text) {
  flash = { text, until: clock() + 6 };
}

async function reload() {
  const m = await loadData().catch(() => null);
  if (!m) return;
  await setLang(m.lang);
  const first = (m.turns || [])[0];
  if (first) {
    if (lastTurnAt > 0 && first.at > lastTurnAt) receipts.push({ usd: first.usd, name: first.name || "", born: clock() });
    lastTurnAt = Math.max(lastTurnAt, first.at);
  }
  const old = model;
  const rec = (x) => (x && x.record && x.record.day_usd) || 0, today = (x) => (x && x.today && x.today.usd) || 0;
  if (old && rec(old) > 0 && today(old) < rec(old) && today(m) >= rec(m) && rec(m) > 0) showFlash(L("单日新高 ✦ ", "New best day ✦ ") + fmtUSD(today(m)));
  purposeOffice(m,nowMs());
  model = m;
  if (QUERY.get("receipt") === "1" && first && !receipts.length) receipts.push({ usd: first.usd, name: first.name || "", born: Infinity });
}

/// The current job's state in the office, else the pet's own mood.
function petStatus(m) {
  const job = m.activity && m.activity.job;
  const mine = job && (m.office || []).find((o) => o.id === job.id);
  const s = mine ? officeStatus(mine, m) : null;
  if (s && ["working", "waiting", "fuming", "happy"].includes(s)) return s;
  if ((m.activity && m.activity.working) > 0) return "working";
  const mood = m.character && m.character.mood;
  return ["happy", "proud"].includes(mood) ? "happy" : mood === "sleepy" ? "sleeping" : "idle";
}

function pillText() {
  const t = clock();
  if (t < flash.until) return [{ text: flash.text, font: `600 11.5px ${SANS}`, color: "#fff" }];
  receipts = receipts.filter((r) => r.born === Infinity || t - r.born <= 2.8);
  const rc = receipts[receipts.length - 1];
  if (rc) return [{ text: "+" + fmtUSD(rc.usd) + (rc.name ? " · " + rc.name : ""), font: `600 11.5px ${MONO}`, color: "#fff" }];
  if (hovering && model) {
    return [
      { text: L("今天 ", "Today "), font: `500 11.5px ${SANS}`, color: "rgba(255,255,255,0.7)" },
      { text: fmtUSD((model.today && model.today.usd) || 0), font: `600 11.5px ${MONO}`, color: "#fff" },
    ];
  }
  return null;
}

// Same occupation shares a keyboard. Pressure is local to that keyboard,
// so a busy developer doesn't make the analyst next door panic.
const heat = (n) => ["", "#61e9be", "#72d9ff", "#ffce54", "#ff914c", "#ff5b5b"][Math.min(5, n)];
const calm = matchMedia("(prefers-reduced-motion: reduce)");
let hitKey = "", layout = null, previous = null, nextLayout = 0;

function petLayout(m, now) {
  if (m === previous && now < nextLayout) return layout;
  previous = m;
  const team = liveTeam(m, now);
  const count = team.groups.length;
  // Keep every role legible. More than eight jobs share rotating pages.
  const page = count > 8 ? Math.floor(now / 6000) % Math.ceil(count / 8) : 0;
  const groups = team.groups.slice(page * 8, page * 8 + 8);
  const n = groups.length, cols = n <= 3 ? n : Math.ceil(n / 2);
  const actors = groups.map((g, i) => {
    const row = Math.floor(i / cols), k = Math.min(cols, n - row * cols);
    const w = n === 1 ? 88 : n === 2 ? 81 : n === 3 ? 65 : 45;
    const h = n <= 3 ? w * .89 : 41;
    const x = W / 2 + (i % cols - (k - 1) / 2) * Math.min(w + 16, 220 / k);
    const bottom = n > 3 ? 74 + row * 53 : 123 - (n === 3 && i !== 1 ? 6 : 0);
    return { ...g, x, box: { x: x - w / 2, y: bottom - h, w, h } };
  });
  const boxes = actors.length ? actors.map(({ box: b }) => [b.x - 3, b.y - 6, b.w + 6, b.h + 16]) : [[BOX.x, BOX.y, BOX.w, BOX.h]];
  if (actors.length) boxes.push([W / 2 - 46, 0, 92, 26]);
  const key = JSON.stringify(boxes);
  if (hitKey !== key) {
    hitKey = key;
    invoke("pet_hits", { boxes }).catch(() => { hitKey = ""; });
  }
  nextLayout = Math.min(count > 8 ? (Math.floor(now / 6000) + 1) * 6000 : Infinity, ...team.running.map((s) => s.until));
  layout = { ...team, actors };
  return layout;
}

function rounded(x, y, w, h, r, fill, stroke) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  ctx.fillStyle = fill;
  ctx.fill();
  if (stroke) {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 1;
    ctx.stroke();
  }
}

// A small terminal for each concurrent line, with packets travelling
// between its screen and the keyboard.
function terminals(g, t) {
  const n = g.lanes.length;
  if (n < 2) return;
  const visible = Math.min(n, 6);
  for (let i = 0; i < visible; i++) {
    const side = i % 2 ? 1 : -1, row = Math.floor(i / 2);
    const rows = Math.ceil((visible - i % 2) / 2);
    const x = 115 + side * (81 + 5 * (row % 2));
    const y = 79 + (row - (rows - 1) / 2) * 35 + 2 * Math.sin(t * 3 + i);
    const color = laneColor(g.lanes[i]);
    const p = (t * (.64 + n * .05) + i * .38) % 1;
    ctx.save();
    ctx.lineWidth = 2;
    ctx.strokeStyle = color;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.quadraticCurveTo(x, 115, 115, 115);
    ctx.stroke();
    rounded(x + (115 - x) * p * p - 2, 113 + (y - 115) * (1 - p) ** 2, 5, 5, 3, "#fff", color);
    ctx.translate(x, y);
    ctx.rotate(side * .095);
    rounded(-20, -13, 40, 27, 6, "#1d2332", "#0c1422");
    rounded(-19, -12, 38, 6, [5, 5, 0, 0], color);
    for (let k = 0; k < 3; k++) rounded(-16 + k * 4, -10, 2, 2, 1, "#fff");
    if (i === 5 && n > 6) {
      ctx.font = "bold 12px " + MONO;
      ctx.fillStyle = "white";
      ctx.fillText("+" + (n - 5), -10, 8);
    } else {
      for (let k = 0; k < 3; k++) {
        const length = 9 + ((k * 7 + i * 3 + Math.floor(t * 6)) % 14);
        rounded(-14 + (k % 2) * 4, -2 + k * 5, length, 2, 1, k === 0 ? "#fff" : color);
      }
    }
    ctx.restore();
  }
}

function actor(g, time, dark, multiple) {
  const n = g.lanes.length, load = Math.min(5, n), b = g.box;
  const speed = 3 + 1.85 * load, beat = Math.sin(time * speed);
  const color = heat(n);
  ctx.save();
  ctx.translate(g.x, b.y + b.h);
  ctx.scale(b.w / 84, b.h / 74);
  ctx.beginPath();
  ctx.ellipse(0, 2, 37, 6, 0, 0, 2 * Math.PI);
  ctx.fillStyle = "rgba(17,24,38,.23)";
  ctx.fill();
  if (n >= 3) {
    // Flare behind the character. Deliberately no fullscreen flashes.
    const glow = ctx.createRadialGradient(0,-34,18,0,-34,55);
    glow.addColorStop(0, color);
    glow.addColorStop(1, color + "00");
    ctx.fillStyle = glow;
    ctx.fillRect(-56,-90,112,105);
    for (let i = 0; i < load - 2; i++) {
      const side = i % 2 ? 1 : -1;
      const p = (time * 1.6 + .36 * i) % 1;
      ctx.save();
      ctx.translate(side * (34 + 11 * p), -45 - 35 * p);
      ctx.rotate(side * .4);
      ctx.globalAlpha = Math.sin(p * Math.PI);
      ctx.fillStyle = "#ffca46";
      ctx.strokeStyle = "#922e13";
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      for (const [x,y] of [[0,-9],[-6,1],[-1,1],[-2,9],[6,-2],[1,-2],[5,-9]]) ctx.lineTo(x,y);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }
  }
  ctx.save();
  ctx.translate(beat * (load - 1) * .9, -(1 + beat) * (1 + .35 * load));
  ctx.rotate((load - 1) * .027 * Math.cos(time * speed * .6));
  const eyes = ["", "E01", "E02", "E07", "E10", "E12"][load];
  const look = load === 3 && beat > .25 ? "E05" : eyes;
  themeDango(ctx, { x: -42, y: -74, w: 84, h: 74 }, g.job, n >= 4 ? "fuming" : "working", dark,
    { eyes: blinking("working", time) ? "E09" : look, pose: "working", load: calm.matches ? 0 : load, t: time });
  if (n >= 3) {
    const p = (time * 1.6) % 1;
    ctx.translate(34, -55 + p * 18);
    ctx.rotate(.24);
    ctx.beginPath();
    ctx.moveTo(0,-9);
    ctx.bezierCurveTo(2,-4,9,5,0,6);
    ctx.bezierCurveTo(-9,5,-2,-4,0,-9);
    ctx.fillStyle = "#65d8ff";
    ctx.fill();
    ctx.strokeStyle = "#184563";
    ctx.lineWidth = 1.2;
    ctx.stroke();
    rounded(-2,0,2,3,1,"white");
  }
  ctx.restore();
  ctx.restore();
  if (!multiple) return;
  // Separate, legible counters even when several jobs wear similar hats.
  const text = "×" + n;
  ctx.font = "bold 12px " + MONO;
  const w = Math.ceil(ctx.measureText(text).width) + 12, bottom = b.y + b.h;
  rounded(g.x - w / 2, bottom - 4, w, 16, 8, "#18212e", color);
  ctx.fillStyle = color;
  ctx.textAlign = "center";
  ctx.fillText(text, g.x, bottom + 8);
  ctx.textAlign = "start";
}

function drawTeam(team, t, dark) {
  const frozen = calm.matches;
  const actors = team.actors;
  if (actors.length === 1) terminals(actors[0], frozen ? .3 : t);
  actors.forEach((g, i) => actor(g, frozen ? .4 : t + i * .43, dark, actors.length > 1));
  const n = team.running.length;
  const label = n > 1 ? L(n + " 路并行", n + " parallel") : L("1 路运行", "1 running");
  const waiting = team.waiting.length ? L(" · " + team.waiting.length + " 待批", " · " + team.waiting.length + " waiting") : "";
  const notification = pillText();
  const text = notification ? label + " · " + notification.map((r) => r.text).join("") : label + waiting;
  ctx.save();
  ctx.font = "bold 12px " + SANS;
  const width = Math.min(222, Math.ceil(ctx.measureText(text).width) + 38);
  const x = (W - width) / 2;
  const color = heat(n);
  rounded(x, 2, width, 22, 11, "#18212ef5", "#ffffff77");
  for (let i = 0; i < 3; i++) {
    const h = 4 + (frozen ? i * 3 : 4 * (1 + Math.sin(7 * t + i * 1.9)));
    rounded(x + 10 + 4 * i, 13 - h / 2, 2.5, h, 2, color);
  }
  ctx.fillStyle = "#fff";
  ctx.textBaseline = "middle";
  ctx.fillText(text, x + 27, 13.5, width - 35);
  ctx.restore();
}

function draw() {
  ctx.clearRect(0, 0, W, H);
  if (!model) return;
  const t = clock(), dark = isDark();
  const team = petLayout(model, nowMs());
  if (team.actors.length) return drawTeam(team, t, dark);
  const status = team.waiting.length ? "waiting" : model.parallel && model.activity?.working ? "idle" : petStatus(model);
  // A soft shadow on the ground, then the 团子 bobbing slowly over it.
  const bob = (3 * (1 - Math.cos((t / 3) * 2 * Math.PI))) / 2;
  const sh = { x: BOX.x + BOX.w / 2 - 34 + bob, y: H - 5 - 11, w: 68 - 2 * bob, h: 11 };
  ctx.save();
  ctx.translate(sh.x + sh.w / 2, sh.y + sh.h / 2);
  ctx.scale(sh.w / 2, sh.h / 2);
  const g = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
  g.addColorStop(0, "rgba(0,0,0,0.22)");
  g.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(0, 0, 1, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
  const face = { x: BOX.x, y: BOX.y - bob, w: BOX.w, h: BOX.h };
  const job = team.waiting[0]?.job || model.activity?.job?.id || "";
  themeDango(ctx, face, job, blinking(status, t) ? "sleeping" : status, dark, { pose: status, t });
  stateExtras(ctx, status, t, face);

  const runs = pillText() || (team.waiting.length ? [{
    text: L(team.waiting.length + " 路待批准", team.waiting.length + " waiting"),
    font: "bold 12px " + SANS, color: "#ffcf60",
  }] : null);
  if (!runs) return;
  let tw = 0;
  for (const r of runs) {
    ctx.font = r.font;
    r.w = ctx.measureText(r.text).width;
    tw += r.w;
  }
  const w = Math.min(W - 8, tw + 20), h = 22;
  const p = { x: (W - w) / 2, y: BOX.y - 3 - 12 - h }; // still while the 团子 bobs (macOS theme.swift drawCard)
  ctx.beginPath();
  ctx.roundRect(p.x, p.y, w, h, h / 2);
  ctx.fillStyle = "rgba(26,26,26,0.86)";
  ctx.fill();
  // A faint rim so it still reads on a dark wallpaper.
  ctx.beginPath();
  ctx.roundRect(p.x + 0.5, p.y + 0.5, w - 1, h - 1, (h - 1) / 2);
  ctx.strokeStyle = "rgba(255,255,255,0.16)";
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.save();
  ctx.beginPath();
  ctx.rect(p.x + 10, p.y, w - 20, h);
  ctx.clip();
  ctx.textBaseline = "middle";
  let x = p.x + 10;
  for (const r of runs) {
    ctx.font = r.font;
    ctx.fillStyle = r.color;
    ctx.fillText(r.text, x, p.y + h / 2 + 0.5);
    x += r.w;
  }
  ctx.restore();
}

// 24 frames a second, as on a Mac.
let lastFrame = 0;
function frame(ts) {
  if (ts - lastFrame >= 1000 / 24 - 1) {
    lastFrame = ts;
    draw();
  }
  requestAnimationFrame(frame);
}

// Click opens the panel; a drag of more than 2 px moves the pet.
let down = null;
canvas.addEventListener("mousedown", (e) => {
  if (e.button === 0) down = { x: e.screenX, y: e.screenY };
});
canvas.addEventListener("mousemove", (e) => {
  if (down && Math.abs(e.screenX - down.x) + Math.abs(e.screenY - down.y) > 2) {
    down = null;
    if (TAURI) TAURI.window.getCurrentWindow().startDragging();
  }
});
canvas.addEventListener("mouseup", (e) => {
  if (e.button === 0 && down) invoke("toggle_panel");
  down = null;
});
window.addEventListener("contextmenu", (e) => {
  e.preventDefault();
  invoke("pet_menu");
});

onAppEvent("hover", (on) => (hovering = on));
onAppEvent("flash", (text) => showFlash(text));
onAppEvent("reload", () => setTimeout(reload, 600));
onAppEvent("appearance", (a) => (appearanceChoice = a));

(async () => {
  await loadAppearance();
  await loadArt();
  await reload();
  setInterval(reload, 2000);
  requestAnimationFrame(frame);
})();
