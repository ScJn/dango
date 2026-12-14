// Local scheduling and an optional manual prompt / JSON exchange.
"use strict";
let topicParents = {}, groupingNow = false;
let topicLabels = {}, topicEditor = null, topicNotice = "", allTopics = false;

let topicSchedule = null;

function autoSettings() {
  if (!topicSchedule) return "";
  const {mode,available,progress} = topicSchedule;
  const modes = [
    ["off",L("关闭","Off")],["6h",L("每 6 小时","Every 6 h")],
    ["daily",L("每天 20:00","Daily at 20:00")],["weekly",L("周日 20:00","Sun 20:00")]
  ];
  let note = available
    ? L("本机 DeepSeek R1 8B 仅处理已结束且待归纳的 Codex 回合。开启后首次补跑，之后按所选周期运行。", "Local DeepSeek R1 8B handles completed Codex turns without a topic. First run catches up automatically.")
    : L("自动归纳需要本机 Ollama 和 DeepSeek R1 8B。", "Requires local Ollama and DeepSeek R1 8B.");
  if (mode !== "off" && progress?.retry_at) note += L(" 上次未完成，稍后自动重试。"," Will retry automatically.");
  const last = mode !== "off" && progress?.last_ok ?
    L("最近检查 ","Last check ") + clockLabel(progress.last_ok,true) + L(" · 新增 "," · Added ") + progress.updated + L(" 轮"," turns") : "";
  return `<section class="topic-step topic-auto">
    <div class="row between"><strong>${L("本机自动归纳","On-device topics")}</strong>
    <select aria-label="${L("归纳周期","Frequency")}" ${!available && mode==="off"?"disabled":""}>
      ${modes.map(([key,label])=>`<option value="${key}" ${mode===key?"selected":""} ${!available&&key!=="off"?"disabled":""}>${label}</option>`).join("")}
    </select></div>
    <div class="work-note">${note}</div>
    ${last ? `<div class="topic-last">${last}</div>` : ""}
    <div class="row between topic-control"><span>${L("近 7 天 · 最多 15 个主题","Last 7 days · Up to 15 topics")}</span>
      <button class="topic-button" data-topic-now ${!available || groupingNow ? "disabled":""}>${groupingNow ? L("归纳中…","Working…") : L("立即归纳","Run now")}</button></div>
  </section>`;
}

async function setSchedule(select, state) {
  select.disabled = true;
  try {
    topicSchedule = await invoke("topic_schedule",{mode:select.value});
    state.status = "";
  } catch (e) { state.status = String(e); }
  if (topicEditor === state) render();
}

async function readTopics() {
  try {
    const [labels, settings, parents] = await Promise.all([
      invoke("topic_labels"), invoke("topic_schedule", {mode:null}), invoke("topic_themes"),
    ]);
    topicLabels = labels || model?.topicLabels || {};
    topicParents = parents || model?.topicParents || {};
    topicSchedule = settings;

  } catch (error) { topicNotice = String(error); }
  if (inWork && !topicEditor) render();
}

function closeEditor() {
  topicEditor = null;
  workDetail = "";
  workAxis = "topic";
  render();
  document.getElementById("scroll").scrollTop = 0;
}

function openEditor(a, from, now) {
  const ids = a.tasks.map(t => t.ref).filter(Boolean);
  const pending = a.tasks.filter(t => t.ref && !t.topic && t.tool === "Codex").length;
  topicEditor = {
    manual: !topicSchedule || topicSchedule.mode === "off",
    ids, pending, onlyNew: pending > 0, prompt: "", raw: "", status: "", busy: false,
    scope: projectLabel(workProject) + " · " + clockLabel(from,true) + " – " + clockLabel(now,true),
  };
  render();
  document.getElementById("scroll").scrollTop = 0;
}

function renderEditor() {
  const state = topicEditor;
  const page = el(`<section class="work-page topic-editor">
    <div class="row between abti-top">
      <button class="abti-back">‹ ${L("返回","Back")}</button>
      <strong>${L("AI 归纳主题","AI topics")}</strong>
      <button class="round-btn" aria-label="${L("收起","Close")}">${CHEVRON}</button>
    </div>
    ${autoSettings()}
    <details class="topic-manual" ${state.manual ? "open":""}>
    <summary>${L("手动归纳与导入","Manual prompt and import")}</summary>
    <div class="topic-scope">${esc(state.scope)}</div>
    <section class="topic-step">
      <strong>1　${L("生成 Prompt，交给任意 AI","Prepare a prompt for any AI")}</strong>
      <div class="work-note">${L("按需读取本地 Codex 提问和最终答复的短摘录。复制前请检查并删去敏感内容，Dango 不会自动上传。","Uses short local Codex request and answer excerpts. Remove sensitive content before copying. No automatic upload.")}</div>
      <div class="row between topic-control">
        <label><input type="checkbox" ${state.onlyNew ? "checked":""} ${!state.pending || state.busy ? "disabled":""}>
          ${L("仅待归纳","Only new")} · ${state.pending}</label>
        <button class="topic-button" data-generate ${state.busy ? "disabled":""}>${L("生成预览","Preview")}</button>
      </div>
      <div data-preview ${state.prompt ? "":"hidden"}>
        <textarea rows="6" spellcheck="false" aria-label="Prompt"></textarea>
        <div class="row between topic-control"><span class="sec" data-size></span>
        <button class="topic-button" data-copy>${L("复制 Prompt","Copy prompt")}</button></div>
      </div>
    </section>
    <section class="topic-step">
      <strong>2　${L("粘贴 AI 返回的 JSON","Paste the AI's JSON")}</strong>
      <div class="work-note">${L("也可直接导入已有结果。只更新本次包含的回合，未覆盖的主题保留。占比由 Dango 计算。","Import existing results here. Only listed turns change. Dango calculates the shares.")}</div>
      <textarea data-result rows="5" spellcheck="false" aria-label="JSON" placeholder='{"version":1,"topics":[{"title":"…","ids":["…"]}]}'></textarea>
      <div class="row between topic-control">
        <span>${L("当前范围","In scope")} · ${state.ids.length} ${L("轮","turns")}</span>
        <button class="topic-button" data-import ${state.busy ? "disabled":""}>${L("导入主题","Import")}</button>
      </div>
    </section>
    </details>
    <div role="status" class="work-note">${esc(state.status)}</div>
  </section>`);
  const one = s => page.querySelector(s);
  const prompt = one("[data-preview] textarea"), result = one("[data-result]");
  const size = () => one("[data-size]").textContent = prompt.value.length.toLocaleString() + L(" 字符 · 可编辑"," chars · editable");
  const cadence = one(".topic-auto select");
  if (cadence) cadence.onchange = () => setSchedule(cadence, state);
  const run = one("[data-topic-now]");
  if (run) run.onclick = async () => {
    if (groupingNow) return;
    groupingNow = true;
    state.status = L("正在本机整理全部项目，已有主题将保留。","Grouping all projects locally. Existing themes are preserved.");
    render();
    try {
      const count = await invoke("topic_now");
      await readTopics();
      topicNotice = L("归纳完成 · 新增 "+count+" 轮，原有细项已保留。", "Done · "+count+" new turns. Existing items preserved.");
      if (topicEditor === state) {
        workPeriod = "week";
        workProject = "";
        allTopics = false;
        closeEditor();
      }
    } catch(e) { state.status = String(e); }
    finally {
      groupingNow = false;
      if (topicEditor) render();
    }
  };
  const manual = one(".topic-manual");
  manual.ontoggle = () => {
    if (manual.isConnected) { state.manual = manual.open; fitWindow(); }
  };
  prompt.value = state.prompt;
  result.value = state.raw;
  size();
  prompt.oninput = () => {state.prompt = prompt.value; size();};
  result.oninput = () => state.raw = result.value;
  one(".abti-back").onclick = closeEditor;
  one(".round-btn").onclick = () => invoke("close_panel");
  one("input").onchange = e => {
    state.onlyNew = e.target.checked;
    state.prompt = "";
    state.status = "";
    render();
  };
  one("[data-copy]").onclick = async () => {
    try {
      await copy(state.prompt);
      one("[data-copy]").textContent = L("已复制 ✓","Copied ✓");
    } catch (_) {
      prompt.select();
      one("[data-copy]").textContent = L("请按 Ctrl+C","Press Ctrl+C");
    }
  };
  async function exchange(generate) {
    if (state.busy) return;
    state.busy = true;
    state.status = generate ? L("正在本机整理摘录…","Preparing excerpts…") : L("正在核对编号…","Checking IDs…");
    render();
    try {
      if (generate) {
        state.prompt = await invoke("topic_prompt",{ids:state.ids, pending:state.onlyNew});
        if (!state.prompt) throw new Error(L("请使用桌面版生成 Prompt","Open the desktop app to generate a prompt"));
        state.status = "";
      } else {
        const n = await invoke("topic_import",{ids:state.ids,raw:state.raw});
        if (!n) throw new Error(L("未导入任何记录","No records imported"));
        topicNotice = L("已更新 " + n + " 轮","Updated " + n + " turns");
        await readTopics();
        if (topicEditor === state) closeEditor();
      }
    } catch (e) {
      state.status = String(e);
    } finally {
      state.busy = false;
      if (topicEditor === state) {
        render();
        if (state.status) content.querySelector('[role="status"]').scrollIntoView({block:"nearest"});
      }
    }
  }
  one("[data-generate]").onclick = () => exchange(true);
  one("[data-import]").onclick = () => exchange(false);
  content.append(page);
  fitWindow();
}
