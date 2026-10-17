/**
 * api-client.js —— 与 NAS 素材库通信
 *
 * 鉴权：用应用设置页生成的采集 Token（scope 仅 import，可随时吊销），
 * 不走 fnOS 网关登录态 —— 浏览器插件不是 NAS 里的网页，拿不到 X-Trim-*。
 *
 * 所有请求统一带 Authorization: Bearer <token>；失败统一抛 ApiError，
 * 让调用方（popup / background）能统一提示「Token 无效」还是「网络不通」。
 */

export class ApiError extends Error {
  constructor(message, { status = 0, code = "" } = {}) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

/** 读取配置：服务器地址 + Token */
export async function getConfig() {
  const store = await KWINK_API.storage.local.get(["serverUrl", "token", "defaultTags", "autoTag"]);
  return {
    serverUrl: (store.serverUrl || "").replace(/\/+$/, ""),
    token: store.token || "",
    defaultTags: store.defaultTags || [],
    autoTag: store.autoTag ?? true,
  };
}

export async function saveConfig(patch) {
  await KWINK_API.storage.local.set(patch);
}

function authHeaders(token) {
  return {
    Authorization: `Bearer ${token}`,
    "X-Collector-Token": token,
  };
}

function requireConfig(cfg) {
  if (!cfg.serverUrl) throw new ApiError("尚未配置服务器地址，请点击插件图标进入设置");
  if (!cfg.token) throw new ApiError("尚未配置采集 Token，请在素材库设置页生成后复制到这里");
}

/** 连通性测试 */
export async function ping(cfgIn) {
  const cfg = cfgIn || (await getConfig());
  requireConfig(cfg);
  const url = `${cfg.serverUrl}/api/collector/ping`;
  let res;
  try {
    res = await fetch(url, { headers: authHeaders(cfg.token), method: "GET" });
  } catch (e) {
    throw new ApiError(`连不上服务器（${cfg.serverUrl}）：${e?.message || e}`, { code: "NETWORK" });
  }
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    throw new ApiError(unpack(body, res.status) || `服务器返回 ${res.status}`, { status: res.status, code: "HTTP" });
  }
  return body?.data || body;
}

/** 拉取素材库现有标签（入库时预选） */
export async function fetchTags(cfgIn) {
  const cfg = cfgIn || (await getConfig());
  requireConfig(cfg);
  const res = await fetch(`${cfg.serverUrl}/api/collector/tags`, { headers: authHeaders(cfg.token) });
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(unpack(body, res.status) || `拉取标签失败 ${res.status}`, { status: res.status });
  return (body?.data?.items) || [];
}

/**
 * 上传入库：files 为 [{ blob, filename, url, pageUrl, name, kind, note }]
 * 与后端契约 docs/api-contract.md 的 POST /api/collector/import 一致：
 *   files  = 多文件二进制
 *   items  = JSON 字符串数组，与 files **按索引一一对应**
 */
export async function importAssets(items, { cfgIn, onProgress, signal } = {}) {
  const cfg = cfgIn || (await getConfig());
  requireConfig(cfg);

  const form = new FormData();
  const meta = [];

  for (const it of items) {
    form.append("files", it.blob, it.filename);
    meta.push({
      filename: it.filename,
      url: it.url,
      note: it.note || "",
      tagIds: it.tagIds || [],
    });
  }
  form.append("items", JSON.stringify(meta));

  let res;
  try {
    res = await fetch(`${cfg.serverUrl}/api/collector/import`, {
      method: "POST",
      headers: authHeaders(cfg.token),
      body: form,
      signal,
    });
  } catch (e) {
    if (e?.name === "AbortError") throw e;
    throw new ApiError(`上传失败：${e?.message || e}`, { code: "NETWORK" });
  }

  const body = await res.json().catch(() => null);
  if (!res.ok) {
    throw new ApiError(unpack(body, res.status) || `服务器返回 ${res.status}`, { status: res.status, code: "HTTP" });
  }
  return body?.data || { imported: [], skipped: [], failed: [] };
}

/** 后端统一错误包络 { ok:false, error:{code,message} } → message */
function unpack(body, status) {
  if (body && body.ok === false && body.error) return body.error.message || body.error.code;
  if (body && typeof body === "object" && body.error) return String(body.error);
  return `HTTP ${status}`;
}

/**
 * 下载一个远程资源为 Blob。
 * 走 service worker 的 fetch（MV3 SW 里没有 XHR，但 fetch 可用）。
 * 遇到 CORS 限制时，用 host_permissions 已授权的 fetch 兜底；仍失败则让用户手动另存。
 */
export async function downloadBlob(url, { signal, timeoutMs = 60000 } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  if (signal) signal.addEventListener("abort", () => ctrl.abort(), { once: true });
  try {
    const res = await fetch(url, { signal: ctrl.signal, credentials: "omit" });
    if (!res.ok) throw new ApiError(`下载失败 ${res.status}: ${url}`, { status: res.status });
    const blob = await res.blob();
    if (!blob.size) throw new ApiError("下载到空文件（可能是防盗链）", { status: 0, code: "EMPTY" });
    return blob;
  } finally {
    clearTimeout(timer);
  }
}