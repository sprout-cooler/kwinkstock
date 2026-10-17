/**
 * browser-api.js —— 跨浏览器命名空间垫片
 *
 * Chrome/Edge 只有 chrome.*，Firefox 优先 browser.*（也是 Promise 风格）。
 * 这里统一导出 api，popup/options（ESM）与 content script（普通脚本）都能用。
 *
 * 注意：content script 里不能 import，所以这个文件以全局脚本形式先于 content.js 注入。
 */
const api = (typeof globalThis.browser !== "undefined" && globalThis.browser.runtime)
  ? globalThis.browser
  : globalThis.chrome;

// 全局导出（content script 用）
if (typeof globalThis !== "undefined") {
  globalThis.KWINK_API = api;
}

// ESM 导出（popup / options 用）
export { api };
export const IS_FIREFOX = typeof globalThis.browser !== "undefined" && !!globalThis.browser.runtime?.getBrowserInfo;

/** 防抖（content script 用） */
export function debounce(fn, wait) {
  let t = null;
  return function (...args) {
    clearTimeout(t);
    t = setTimeout(() => fn.apply(this, args), wait);
  };
}