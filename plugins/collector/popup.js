/**
 * popup.js —— 勾选面：展示当前页媒体 → 勾选 → 下发 background 采集
 */

import { api } from "./browser-api.js";
import { getConfig } from "./api-client.js";

const $ = (id) => document.getElementById(id);

let allItems = [];
let selected = new Set();
let appliedTag = "";

/* ────────────── 启动 ────────────── */

init();

async function init() {
  bindEvents();
  await loadScan();
  await loadTags();
  await checkConfig();
}

function bindEvents() {
  $("btn-options").addEventListener("click", () => {
    api.runtime.openOptionsPage?.();
    window.close();
  });

  $("btn-import").addEventListener("click", doImport);

  $("sel-all").addEventListener("change", (e) => {
    const visible = visibleItems();
    if (e.target.checked) visible.forEach((it) => selected.add(it.id));
    else visible.forEach((it) => selected.delete(it.id));
    render();
  });

  $("filter-kind").addEventListener("change", render);
  $("filter-size").addEventListener("change", render);
  $("tag-select").addEventListener("change", (e) => {
    appliedTag = e.target.value;
  });
}

/* ────────────── 数据 ────────────── */

async function loadScan() {
  let tabId;
  try {
    const [tab] = await api.tabs.query({ active: true, currentWindow: true });
    tabId = tab?.id;
  } catch { /* ignore */ }
  if (tabId == null) return showNotice("无法识别当前标签页", "info");

  const res = await api.runtime.sendMessage({ type: "KWINK_GET_SCAN", tabId });
  if (!res?.ok) {
    showNotice(res?.error || "读取页面失败，试试刷新页面", "info");
    $("notice").innerHTML =
      `${escapeHtml(res?.error || "读取页面失败")}<br/>` +
      `<button id="btn-grant" class="mini-btn">授权读取本页并重试</button>`;
    $("notice").classList.remove("hidden");
    $("btn-grant")?.addEventListener("click", grantAndRetry);
    return;
  }
  allItems = res.items || [];
  // 默认全选大图（>=800px），小图不勾
  for (const it of allItems) {
    const min = Math.max(it.width || 0, it.height || 0);
    if (min >= 800) selected.add(it.id);
  }
  try {
    const u = new URL(res.pageUrl);
    $("page-host").textContent = `${u.hostname}${res.pageTitle ? " · " + res.pageTitle.slice(0, 30) : ""}`;
  } catch {
    $("page-host").textContent = res.pageUrl || "";
  }
  render();
}

async function loadTags() {
  const res = await api.runtime.sendMessage({ type: "KWINK_TAGS" }).catch(() => null);
  const sel = $("tag-select");
  if (res?.ok && res.items?.length) {
    for (const t of res.items) {
      const o = document.createElement("option");
      o.value = t.name;
      o.textContent = t.name;
      sel.appendChild(o);
    }
  }
}

async function checkConfig() {
  const cfg = await getConfig();
  if (!cfg.serverUrl || !cfg.token) {
    showNotice("尚未配置服务器地址与采集 Token，点右上角 ⚙ 设置", "info");
    $("btn-import").disabled = true;
  }
}

/* ────────────── 渲染 ────────────── */

function visibleItems() {
  const kind = $("filter-kind").value;
  const minSize = +$("filter-size").value || 0;
  return allItems.filter((it) => {
    if (kind && it.kind !== kind) return false;
    if (minSize && Math.max(it.width || 0, it.height || 0) < minSize) return false;
    return true;
  });
}

function render() {
  const grid = $("grid");
  grid.innerHTML = "";
  const items = visibleItems();

  if (!items.length) {
    grid.innerHTML = `<div class="empty">本页没有发现可采集的图片/视频<br/><span class="muted">试试切换筛选条件或刷新页面</span></div>`;
    $("toolbar").classList.add("hidden");
    $("foot").classList.add("hidden");
    return;
  }

  $("toolbar").classList.remove("hidden");
  $("foot").classList.remove("hidden");

  const frag = document.createDocumentFragment();
  for (const it of items) {
    const cell = document.createElement("div");
    cell.className = "cell" + (selected.has(it.id) ? " selected" : "");
    if (it.failed) cell.classList.add("failed");

    const img = document.createElement("img");
    img.src = it.url;
    img.loading = "lazy";
    img.alt = it.name || "";
    img.onerror = () => { img.replaceWith(Object.assign(document.createElement("div"), { className: "empty", textContent: "无法预览" })); };
    cell.appendChild(img);

    const dim = Math.max(it.width || 0, it.height || 0);
    const badge = document.createElement("span");
    badge.className = "badge";
    badge.textContent = it.kind === "video" ? `视频 ${dim ? dim + "px" : ""}` : `${dim || "?"}×${it.height || "?"}`;
    cell.appendChild(badge);

    const dim2 = document.createElement("span");
    dim2.className = "dim";
    dim2.textContent = it.failed || "";
    cell.appendChild(dim2);

    cell.addEventListener("click", () => {
      selected.has(it.id) ? selected.delete(it.id) : selected.add(it.id);
      render();
    });
    frag.appendChild(cell);
  }
  grid.appendChild(frag);

  $("sel-count").textContent = `已选 ${selected.size}`;
  const allSelected = items.every((it) => selected.has(it.id));
  $("sel-all").checked = allSelected;
  $("btn-import").disabled = selected.size === 0;
  $("btn-import").textContent = `采集 ${selected.size} 项`;
}

/**
 * 动态申请本页权限（host_permissions 已收敛为空，此处按需申请）。
 * Chrome 会直接授予 activeTab；Firefox 需要走 permissions.request。
 */
async function grantAndRetry() {
  const [tab] = await api.tabs.query({ active: true, currentWindow: true });
  try {
    if (api.permissions?.request) {
      await api.permissions.request({ origins: [new URL(tab.url).origin + "/*"] });
    }
  } catch { /* 用户拒绝则继续尝试注入 */ }
  await loadScan();
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

/* ────────────── 采集 ────────────── */

async function doImport() {
  const toSend = allItems.filter((it) => selected.has(it.id)).map((it) => ({
    ...it,
    tagNames: appliedTag ? [appliedTag] : [],
  }));
  if (!toSend.length) return;

  const btn = $("btn-import");
  btn.disabled = true;
  $("status").textContent = `正在采集 ${toSend.length} 项…`;

  const res = await api.runtime.sendMessage({ type: "KWINK_IMPORT", items: toSend }).catch((e) => ({
    ok: false, error: e?.message || String(e),
  }));

  if (!res?.ok) {
    $("status").textContent = "失败";
    showNotice(res?.error || "采集失败", "err");
    btn.disabled = false;
    return;
  }

  const imported = res.imported?.length || 0;
  const skipped = res.skipped?.length || 0;
  const failed = res.failed?.length || 0;
  const parts = [`入库 ${imported}`];
  if (skipped) parts.push(`重复跳过 ${skipped}`);
  if (failed) parts.push(`失败 ${failed}`);
  $("status").textContent = parts.join(" · ");

  if (failed) showNotice(`${failed} 项失败：${(res.failed[0]?.reason || "").slice(0, 120)}`, "err");

  // 成功项从列表移除并清空选择
  const okIds = new Set((res.imported || []).map((a) => a.id));
  if (imported && !skipped) {
    // 后端返回的是入库后的 asset，不含前端 id，用 url 对齐移除
    const doneUrls = new Set((res.imported || []).map((a) => a.sourceUrl).filter(Boolean));
    allItems = allItems.filter((it) => !(selected.has(it.id) && doneUrls.has(it.url)));
    selected.clear();
  }
  void okIds;
  render();
  btn.disabled = false;
}

function showNotice(msg, kind = "err") {
  const el = $("notice");
  el.textContent = msg;
  el.className = `notice${kind === "info" ? " info" : ""}`;
  el.classList.remove("hidden");
}