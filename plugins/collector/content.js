/**
 * content.js —— 页面媒体嗅探
 *
 * 在页面里收集可见的图片/视频源，回报给 popup 展示与勾选。
 * 注意：只做"发现"，不下载、不上传；真正的下载与入库都在 background 里做。
 * 后台页面（popup/background）通过 window.postMessage 与本页通信，
 * 因为 popup 无法直接读页面 DOM（需 activeTab + scripting 注入，本方案更轻）。
 *
 * 依赖：browser-api.js 必须先于本文件注入（见 manifest content_scripts 顺序），
 * 提供全局 api（chrome/browser 垫片）与 debounce。
 */

(() => {
  const api = globalThis.KWINK_API || globalThis.chrome;
  const debounce = (fn, wait) => {
    let t = null;
    return function (...args) {
      clearTimeout(t);
      t = setTimeout(() => fn.apply(this, args), wait);
    };
  };

  const IMAGE_EXT = /\.(jpe?g|png|gif|webp|avif|bmp|svg|heic|heif|tiff?)(\?|#|$)/i;
  const VIDEO_EXT = /\.(mp4|webm|mov|m4v|ogv|mkv)($|\?|#)/i;

  /** 过滤掉明显不是素材的图：图标、占位、1x1 像素、追踪像素 */
  function isJunk(url, w, h) {
    if (!url) return true;
    if (/^data:/.test(url)) return true;               // data URI：base64 内联图不入库
    if (/(^|\/)(blank|spacer|pixel|1x1|transparent|placeholder)[.\-_]/i.test(url)) return true;
    if (/analytics|tracking|beacon|pixel|doubleclick|scorecardresearch|googletagmanager/i.test(url)) return true;
    if (w && h && (w <= 2 || h <= 2)) return true;      // 追踪像素常见 1x1
    if (w && h && (w < 48 || h < 48)) return true;      // 小图标不入素材库
    return false;
  }

  function absolute(u) {
    try { return new URL(u, location.href).href; } catch { return null; }
  }

  function guessName(url, pageTitle, idx) {
    try {
      const u = new URL(url);
      const base = decodeURIComponent(u.pathname.split("/").filter(Boolean).pop() || "");
      const clean = base.replace(IMAGE_EXT, "").replace(VIDEO_EXT, "").replace(/[^\w一-龥.-]+/g, "_");
      if (clean && clean.length > 2) return clean;
    } catch { /* ignore */ }
    const t = (pageTitle || "web").replace(/[^\w一-龥]+/g, "_").slice(0, 40);
    return `${t || "web"}_${idx + 1}`;
  }

  function extOf(url, kind) {
    const m = url.match(/\.([a-z0-9]{2,5})(?:\?|#|$)/i);
    if (m && !/^(?:v|m|q)\d/i.test(m[1])) return m[1].toLowerCase();
    return kind === "video" ? "mp4" : "jpg";
  }

  function collect() {
    const found = new Map(); // url -> item
    const push = (rawUrl, kind, w, h, fromEl) => {
      const url = absolute(rawUrl);
      if (!url) return;
      if (url.startsWith("data:") || url.startsWith("blob:")) return;
      if (isJunk(url, w, h)) return;
      if (found.has(url)) return;
      found.set(url, {
        url,
        kind,
        width: w || 0,
        height: h || 0,
        // video 标签嗅探 currentSrc / src / 常见 HLS 直链
        ext: extOf(url, kind),
        tag: fromEl,
      });
    };

    // <img>：优先取当前实际解码出来的源（srcset 常常更贴近展示图）
    document.querySelectorAll("img").forEach((img) => {
      const w = img.naturalWidth || img.width;
      const h = img.naturalHeight || img.height;
      const current = img.currentSrc || img.src;
      push(current, "image", w, h, "img");
      // srcset 里挑最大的一张作为候选
      if (img.srcset) {
        const last = img.srcset.split(",").map((s) => s.trim().split(/\s+/)).pop();
        if (last && last[0]) push(last[0], "image", w, h, "srcset");
      }
    });

    // <video> / <source>：视频封面 poster 也一并收
    document.querySelectorAll("video").forEach((v) => {
      const w = v.videoWidth || v.clientWidth;
      const h = v.videoHeight || v.clientHeight;
      if (v.poster) push(v.poster, "image", w, h, "poster");
      v.querySelectorAll("source").forEach((s) => {
        if (s.type && s.type.startsWith("video/")) push(s.src || s.getAttribute("src"), "video", w, h, "source");
      });
      if (v.currentSrc) push(v.currentSrc, "video", w, h, "video");
      else if (v.src) push(v.src, "video", w, h, "video");
    });

    // <source>（audio 里也可能夹 video，忽略 audio）
    document.querySelectorAll("audio source, video > source[src]").forEach((s) => {
      const t = s.type || "";
      if (t.startsWith("video/")) push(s.src || s.getAttribute("src"), "video", 0, 0, "source");
    });

    // 明显的大幅背景图（只收 >= 600px 的，避免满屏图标背景）
    const bgNodes = Array.from(document.querySelectorAll("body *")).slice(0, 3000);
    for (const el of bgNodes) {
      const bg = getComputedStyle(el).backgroundImage;
      if (!bg || bg === "none" || bg.length < 40) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width < 600 || rect.height < 400) continue;
      const m = bg.match(/url\((['"]?)(.*?)\1\)/);
      if (m) push(m[2], "image", Math.round(rect.width), Math.round(rect.height), "background");
    }

    const pageUrl = location.href;
    const pageTitle = document.title || "";
    const items = Array.from(found.values()).map((it, i) => ({
      ...it,
      id: `${i}_${hash(it.url)}`,
      name: guessName(it.url, pageTitle, i),
      pageUrl,
      pageTitle,
    }));

    return { pageUrl, pageTitle, items };
  }

  function hash(s) {
    let h = 5381;
    for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
    return h.toString(36);
  }

  // 供 popup / background 调用的注入接口
  api.runtime.onMessage.addListener?.((msg, _sender, sendResponse) => {
    if (msg?.type === "KWINK_COLLECT") {
      try {
        sendResponse({ ok: true, ...collect() });
      } catch (e) {
        sendResponse({ ok: false, error: String(e?.message || e) });
      }
      return true; // 异步响应
    }
  });

  // popup 打开时 inject 不到本页时的兜底：页面主动上报给 background
  api.runtime.sendMessage?.({ type: "KWINK_PAGE_SCAN" }).catch(() => {});
  document.addEventListener("KWINK_SCAN", () => {
    api.runtime.sendMessage?.({ type: "KWINK_PAGE_SCAN" }).catch(() => {});
  });

  // 监听 SPA 路由变化 / 懒加载，变化后让 background 重新抓一次当前页
  const notify = debounce(() => {
    api.runtime.sendMessage?.({ type: "KWINK_PAGE_SCAN" }).catch(() => {});
  }, 800);
  new MutationObserver(notify).observe(document, { childList: true, subtree: true });
  addEventListener("popstate", notify);
  addEventListener("hashchange", notify);
  window.addEventListener("scroll", () => {
    // 滚动加载更多图片时才需要重扫，节流 1.5s
    clearTimeout(window.__kwinkScrollT);
    window.__kwinkScrollT = setTimeout(notify, 1500);
  }, { passive: true });
})();