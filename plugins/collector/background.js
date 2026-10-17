/**
 * background.js —— MV3 service worker
 *
 * 职责：
 *   1. 接收 content script 的页面扫描结果，缓存给 popup 展示
 *   2. 执行「下载 → 上传入库」的队列任务（并发 2，串行批次上报进度）
 *   3. 失败重试：网络抖动/服务器未就绪时指数退避重试，最多 3 次；
 *      SW 空闲 ~30s 会被杀，所以进度与队列状态落 chrome.storage，不放全局变量
 *   4. 定时任务用 chrome.alarms（SW 里 setTimeout 不可靠）
 *
 * ⚠️ SW 边界：不使用 XMLHttpRequest / localStorage / document。
 */

import { api } from "./browser-api.js";
import { getConfig, fetchTags, importAssets, downloadBlob, ApiError } from "./api-client.js";

const MAX_RETRY = 3;
const CONCURRENCY = 2;
const QUEUE_KEY = "queueState";

/** 当前页扫描结果缓存：tabId -> { pageUrl, pageTitle, items, scannedAt } */
const SCAN_CACHE = Object.create(null);

/* ────────────────────────── 扫描缓存 ────────────────────────── */

api.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    try {
      switch (msg?.type) {
        case "KWINK_PAGE_SCAN": {
          // content script 主动上报：向该 tab 索要清单
          const tabId = sender.tab?.id;
          if (tabId == null) return sendResponse({ ok: false, error: "no tab" });
          const res = await queryTab(tabId);
          if (res) {
            SCAN_CACHE[tabId] = { ...res, scannedAt: Date.now() };
            persistScan(tabId, SCAN_CACHE[tabId]);
            api.action?.setBadgeText?.({ tabId, text: String(res.items?.length || "") }).catch(() => {});
            api.action?.setBadgeBackgroundColor?.({ tabId, color: "#4f8cff" }).catch(() => {});
          }
          return sendResponse({ ok: true, count: res?.items?.length || 0 });
        }

        case "KWINK_GET_SCAN": {
          const tabId = msg.tabId ?? sender.tab?.id;
          const cached = SCAN_CACHE[tabId];
          if (cached) return sendResponse({ ok: true, ...cached });
          // SW 可能刚重启（内存缓存没了）→ 从 storage 恢复
          const stored = await readPersistedScan(tabId);
          if (stored) {
            SCAN_CACHE[tabId] = stored;
            return sendResponse({ ok: true, ...stored });
          }
          // 还没扫过：按需注入 content script 后现场抓
          const res = await queryTab(tabId);
          if (!res) {
            return sendResponse({ ok: false, error: "此页面无法读取（如扩展商店/内部页），换个普通网页试试" });
          }
          SCAN_CACHE[tabId] = { ...res, scannedAt: Date.now() };
          persistScan(tabId, SCAN_CACHE[tabId]);
          api.action?.setBadgeText?.({ tabId, text: String(res.items?.length || "") }).catch(() => {});
          api.action?.setBadgeBackgroundColor?.({ tabId, color: "#4f8cff" }).catch(() => {});
          return sendResponse({ ok: true, ...res });
        }

        case "KWINK_TAGS": {
          const tags = await fetchTags();
          return sendResponse({ ok: true, items: tags });
        }

        case "KWINK_IMPORT": {
          const { items, tags } = msg;
          const result = await runImport(items || [], tags || []);
          return sendResponse({ ok: true, ...result });
        }

        case "KWINK_CONFIG": {
          return sendResponse({ ok: true, config: await getConfig() });
        }

        default:
          return sendResponse({ ok: false, error: "unknown message" });
      }
    } catch (e) {
      return sendResponse({ ok: false, error: e?.message || String(e), code: e?.code || "" });
    }
  })();
  return true; // 异步响应
});

// 页面关闭后清掉该 tab 缓存，避免内存里堆积整页图片 URL
api.tabs?.onRemoved?.addListener?.((tabId) => {
  delete SCAN_CACHE[tabId];
  clearPersistedScan(tabId);
});

/* ────────────────────────── 持久化（SW 会被杀） ────────────────────────── */

async function persistScan(tabId, data) {
  try {
    const all = (await api.storage.local.get(["scanCache"])).scanCache || {};
    all[tabId] = { pageUrl: data.pageUrl, pageTitle: data.pageTitle, items: data.items, scannedAt: data.scannedAt };
    // 只保留最近 20 个 tab，防止 storage 膨胀
    const keys = Object.keys(all);
    if (keys.length > 20) for (const k of keys.slice(0, keys.length - 20)) delete all[k];
    await api.storage.local.set({ scanCache: all });
  } catch { /* ignore */ }
}
async function readPersistedScan(tabId) {
  const all = (await api.storage.local.get(["scanCache"])).scanCache || {};
  return all[tabId] || null;
}
async function clearPersistedScan(tabId) {
  const all = (await api.storage.local.get(["scanCache"])).scanCache || {};
  delete all[tabId];
  await api.storage.local.set({ scanCache: all });
}

/**
 * host_permissions 已按最小权限收敛为空，content script 不会自动注入。
 * 改用 activeTab + scripting 在用户点击插件图标后按需注入
 * （activeTab 由用户点击授予，无需常驻全域权限）。
 */
async function ensureContentScript(tabId) {
  try {
    await api.scripting?.executeScript({
      target: { tabId },
      files: ["browser-api.js", "content.js"],
    });
    return true;
  } catch (e) {
    // 页面受限（chrome://、扩展商店、PDF 查看器等）注入不了属正常
    return false;
  }
}

/** 向指定 tab 索要媒体清单，必要时先注入 content script */
async function queryTab(tabId) {
  let res = await api.tabs.sendMessage(tabId, { type: "KWINK_COLLECT" }).catch(() => null);
  if (res?.ok) return res;
  const injected = await ensureContentScript(tabId);
  if (!injected) return null;
  // 注入后 content.js 会主动上报，稍等再取一次
  await new Promise((r) => setTimeout(r, 350));
  res = await api.tabs.sendMessage(tabId, { type: "KWINK_COLLECT" }).catch(() => null);
  return res?.ok ? res : null;
}

/* ────────────────────────── 导入队列 ────────────────────────── */

/**
 * 执行一批导入：并发 CONCURRENCY，逐个下载并攒成一批上传（减少请求数）。
 * 失败项按指数退避重试 MAX_RETRY 次；仍失败则记入 failed 回报给 popup。
 */
async function runImport(items, tags) {
  const cfg = await getConfig();
  const pageUrl = items[0]?.pageUrl || "";
  const pageTitle = items[0]?.pageTitle || "";

  // 解析目标标签 id（popup 传的是 tag 名）
  let allTags = [];
  try { allTags = await fetchTags(cfg); } catch { /* 标签拉不到就不打标，不阻断入库 */ }
  const nameToId = new Map(allTags.map((t) => [t.name, t.id]));

  const payload = [];
  const failed = [];

  const tasks = items.map(async (it) => {
    const ext = (it.ext || (it.kind === "video" ? "mp4" : "jpg")).replace(/^\./, "");
    const filename = `${it.name || "web_asset"}.${ext}`;
    try {
      const blob = await withRetry(async () => {
        return downloadBlob(it.url, { timeoutMs: 60000 });
      });
      payload.push({
        blob,
        filename,
        url: it.url,
        pageUrl,
        note: it.note || `采集自：${pageTitle || pageUrl}`.slice(0, 200),
        tagIds: (it.tagNames || []).map((n) => nameToId.get(n)).filter(Boolean),
      });
    } catch (e) {
      failed.push({ url: it.url, reason: e?.message || String(e) });
    }
  });

  // 分批并发：每批 CONCURRENCY 个下载，全部下完再一次性上传
  const BATCH = CONCURRENCY;
  for (let i = 0; i < tasks.length; i += BATCH) {
    await Promise.all(tasks.slice(i, i + BATCH));
  }

  if (!payload.length) {
    return { imported: [], skipped: [], failed, total: items.length };
  }

  // 分批上传（单批 ≤ 10 个，控制单请求体积与 NAS 内存）
  const UPLOAD_BATCH = 10;
  const imported = [];
  const skipped = [];
  for (let i = 0; i < payload.length; i += UPLOAD_BATCH) {
    const slice = payload.slice(i, i + UPLOAD_BATCH);
    try {
      const res = await withRetry(() => importAssets(slice, { cfgIn: cfg }));
      imported.push(...(res.imported || []));
      skipped.push(...(res.skipped || []));
      failed.push(...(res.failed || []));
    } catch (e) {
      for (const p of slice) failed.push({ url: p.url, reason: e?.message || String(e) });
    }
  }

  return { imported, skipped, failed, total: items.length };
}

/** 指数退避重试 */
async function withRetry(fn, max = MAX_RETRY) {
  let lastErr;
  for (let attempt = 0; attempt <= max; attempt++) {
    try {
      return await fn();
    } catch (e) {
      lastErr = e;
      // 4xx 是业务错误（如 Token 失效），重试无意义，直接抛
      if (e instanceof ApiError && e.status >= 400 && e.status < 500) throw e;
      if (attempt === max) break;
      const wait = 800 * Math.pow(2, attempt);
      await new Promise((r) => setTimeout(r, wait));
    }
  }
  throw lastErr;
}

/* ────────────────────────── 安装引导 ────────────────────────── */

api.runtime.onInstalled.addListener(async ({ reason }) => {
  if (reason === "install") {
    // 打开设置页引导填写服务器地址与 Token
    api.runtime.openOptionsPage?.();
    await api.notifications?.create?.({
      type: "basic",
      iconUrl: "icons/icon-128.png",
      title: "kwinkstock 采集已安装",
      message: "请填写 NAS 素材库地址与采集 Token（在素材库设置页生成）。",
    }).catch(() => {});
  }
  // SW 唤醒时的兜底：清理上次残留的"进行中"状态（被杀死的中断）
  const st = (await api.storage.local.get([QUEUE_KEY]))[QUEUE_KEY];
  if (st?.running) {
    await api.storage.local.set({ [QUEUE_KEY]: { running: false, done: st.done || 0, failed: st.failed || 0 } });
  }
});