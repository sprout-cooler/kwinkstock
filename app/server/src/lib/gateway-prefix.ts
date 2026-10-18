/**
 * 网关前缀处理工具。
 *
 * 背景（fnOS 金标准 C4 / C5）：
 *   经统一网关访问时，页面挂在 `/app/<appname>/` 下，但 Vite 构建产物的资源引用是
 *   `/assets/xxx.js`（根相对）、前端请求也习惯写成 `/api/xxx`（根相对）。
 *   两者都会绕过 `/app/<appname>/` 打到门户根 → 404 → 页面白屏。
 *
 *   修法两条：
 *     1. 服务端给 index.html 注入 `<base href="…">`（本文件 injectBaseHref）
 *     2. 前端 API 一律用相对路径 `api/xxx`，由 base 决定解析基准
 *
 * 直连 TCP（第三方 NAS / 本地开发）时 gatewayPrefix 形如 /app/kwinkstock 但请求
 * 里不会出现该前缀，此时 base 应为 `/`，行为与直连一致。
 */

/** 去掉网关前缀，返回后端内部视角的路径 */
export function stripGatewayPrefix(url: string, gatewayPrefix: string): string {
  if (!gatewayPrefix || gatewayPrefix === '/') return url;
  const clean = gatewayPrefix.replace(/\/+$/, '');
  if (url === clean) return '/';
  if (url.startsWith(clean + '/')) return url.slice(clean.length) || '/';
  return url;
}

/**
 * 根据请求 URL 推断 `<base href>` 的取值。
 * - 请求带网关前缀（如 /app/kwinkstock/）→ 返回 '/app/kwinkstock/'
 * - 请求为根路径 /                        → 返回 '/'
 */
export function resolveBaseFor(url: string, gatewayPrefix: string): string {
  const clean = (gatewayPrefix || '').replace(/\/+$/, '');
  if (!clean) return '/';
  if (url === clean || url.startsWith(clean + '/')) return clean + '/';
  return '/';
}

/**
 * 在 index.html 的 <head> 里注入 <base href="…">。
 * 已存在 base 标签则替换其 href，避免重复注入。
 */
export function injectBaseHref(html: string, base: string): string {
  const href = base.endsWith('/') ? base : base + '/';
  const tag = `<base href="${href}" />`;

  // 已存在 <base ...>：替换
  if (/<base\b[^>]*>/i.test(html)) {
    return html.replace(/<base\b[^>]*>/i, tag);
  }

  // <head ...> 之后立刻插入
  if (/<head\b[^>]*>/i.test(html)) {
    return html.replace(/<head\b[^>]*>/i, (m) => `${m}\n    ${tag}`);
  }

  // 没有 <head>：退到 <html> 之后
  if (/<html\b[^>]*>/i.test(html)) {
    return html.replace(/<html\b[^>]*>/i, (m) => `${m}\n  <head>\n    ${tag}\n  </head>`);
  }

  return tag + '\n' + html;
}
