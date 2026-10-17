/**
 * options.js —— 配置页：服务器地址 + 采集 Token，保存并测试连通性
 */

import { getConfig, saveConfig, ping } from "./api-client.js";

const $ = (id) => document.getElementById(id);

(async function init() {
  const cfg = await getConfig();
  $("server").value = cfg.serverUrl || "";
  $("token").value = cfg.token || "";

  $("btn-save").addEventListener("click", async () => {
    const serverUrl = $("server").value.trim().replace(/\/+$/, "");
    const token = $("token").value.trim();

    if (!serverUrl) return setResult("请填写素材库地址", "err");
    if (!/^https?:\/\//i.test(serverUrl)) return setResult("地址需以 http:// 或 https:// 开头", "err");
    if (!token) return setResult("请填写采集 Token", "err");

    await saveConfig({ serverUrl, token });
    setResult("已保存，正在测试连接…", "");

    try {
      const res = await ping({ serverUrl, token });
      setResult(`连接成功 · 素材库 v${res.version || "?"}`, "ok");
    } catch (e) {
      const msg = e?.message || String(e);
      setResult(
        /Token|401|403|Forbidden/i.test(msg)
          ? `${msg}（Token 可能已失效，去素材库设置页重新生成）`
          : `${msg}（检查地址是否正确、NAS 是否可达）`,
        "err"
      );
    }
  });
})();

function setResult(text, kind) {
  const el = $("test-result");
  el.textContent = text;
  el.className = `hint ${kind}`;
}