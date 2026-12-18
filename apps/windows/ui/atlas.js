"use strict";

// Keep the modal outside the dashboard so refreshes cannot reset its selection.
const atlasDialog = document.createElement("dialog");
atlasDialog.className = "atlas";
atlasDialog.setAttribute("aria-labelledby","atlas-title");
document.body.append(atlasDialog);
let atlasData, atlasMine, atlasCode, atlasGrid;

async function openAtlas(code) {
  if (atlasDialog.open) return;
  atlasMine = atlasCode = code;
  atlasGrid = false;
  atlasDialog.innerHTML = `<header><button class="atlas-mode"></button>
    <strong id="atlas-title">${L("人格图鉴","Personality guide")}</strong>
    <button class="atlas-x" aria-label="${L("关闭","Close")}">×</button></header>
    <section aria-live="polite"></section><footer></footer>`;
  atlasDialog.querySelector(".atlas-x").onclick = () => atlasDialog.close();
  atlasDialog.querySelector(".atlas-mode").onclick = () => showAtlas(atlasCode,!atlasGrid);
  atlasDialog.showModal();
  try {
    atlasData ??= await (await fetch("abti.json")).json();
    if (atlasDialog.open && atlasMine === code) showAtlas(code,false);
  } catch {
    atlasDialog.querySelector(".atlas-mode").hidden = true;
    atlasDialog.querySelector("section").textContent = L("图鉴加载失败，请关闭后重试。","Could not load the guide. Close and try again.");
  }
}

function stepAtlas(n) {
  const codes = Object.keys(atlasData.types);
  showAtlas(codes[(codes.indexOf(atlasCode)+n+codes.length)%codes.length],false);
}

function showAtlas(code,grid) {
  if (!atlasData) return;
  const {types,dimensions} = atlasData;
  const codes = Object.keys(types);
  const text = (id,field) => esc(L(types[id][field+"_zh"],types[id][field+"_en"]));
  const name = id => text(id,"name");
  const art = id => `<img src="art/scene/T-${id}.png" alt="">`;
  const mode = atlasDialog.querySelector(".atlas-mode");
  const body = atlasDialog.querySelector("section");
  const foot = atlasDialog.querySelector("footer");
  const hadFocus = document.activeElement?.className;
  atlasGrid = grid;
  atlasCode = code;
  mode.textContent = grid ? L("‹ 返回","‹ Back") : L("全部 16 型","All 16");
  if (grid) {
    body.innerHTML = `<div class="atlas-grid">${codes.map(id=>
      `<button data-code="${id}" aria-current="${id===atlasMine}">${art(id)}
        <b>${id}</b><span>${name(id)}</span></button>`).join("")}</div>`;
    foot.innerHTML = `<button data-code="${atlasMine}">${L("我的人格","My type")} · ${atlasMine} ${name(atlasMine)} ›</button>`;
  } else {
    const mine = code === atlasMine;
    const match = types[code].match;
    const traits = dimensions.order.map((key,i)=>{
      const d=dimensions[key], n=d.letters.indexOf(code[i]);
      return `<span class="${!mine && code[i]!==atlasMine[i]?"different":""}"><b>${code[i]}</b> ${esc(L(d.name_zh[n],d.name_en[n]))}</span>`;
    });
    const diff = [...code].filter((c,i)=>c!==atlasMine[i]).length;
    body.innerHTML = `<div class="atlas-hero">
      ${art(code)}<div><small>${code} · ${mine ? L("当前人格","Your type") : L("与你相差 "+diff+" 项",diff+" of 4 differ")}</small>
      <h2>${name(code)}</h2><p>${text(code,"roast")}</p></div></div>
      <div class="atlas-traits">${traits.join("")}</div>
      <div class="atlas-story">${text(code,"story").split("\n\n").map(p=>`<p>${p}</p>`).join("")}</div>
      <button class="atlas-match" data-code="${match}">${art(match)}
        <span><b>${L("默契搭档","Great match")} · ${name(match)}</b>
        <span>${text(code,"match_line")}</span></span><strong>›</strong></button>`;
    foot.innerHTML = `<button class="atlas-prev">‹ ${L("上一型","Prev")}</button>
      <button data-code="${atlasMine}">${mine ? L("我的人格","My type") : L("回到我的人格","My type")} · ${codes.indexOf(code)+1}/${codes.length}</button>
      <button class="atlas-next">${L("下一型","Next")} ›</button>`;
    foot.querySelector(".atlas-prev").onclick = () => stepAtlas(-1);
    foot.querySelector(".atlas-next").onclick = () => stepAtlas(1);
  }
  atlasDialog.querySelectorAll("[data-code]").forEach(btn=>btn.onclick=()=>showAtlas(btn.dataset.code,false));
  body.scrollTop = 0;
  const focus = !grid && ["atlas-next","atlas-prev"].includes(hadFocus) ? foot.querySelector("."+hadFocus) : mode;
  focus.focus({preventScroll:true});
}

atlasDialog.addEventListener("keydown", e=>{
  if (!atlasData || atlasGrid || !["ArrowLeft","ArrowRight"].includes(e.key)) return;
  e.preventDefault();
  stepAtlas(e.key==="ArrowLeft" ? -1 : 1);
});
atlasDialog.addEventListener("click", e=>{
  if (e.target !== atlasDialog || !e.detail) return;
  const r = atlasDialog.getBoundingClientRect();
  if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) atlasDialog.close();
});
atlasDialog.addEventListener("close", ()=>{
  if (inBoss && !atlasDialog.open) {
    render();
    content.querySelector(".atlas-open")?.focus({preventScroll:true});
  }
});
