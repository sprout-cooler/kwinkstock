#!/usr/bin/env bash
# 双形态端到端冒烟：模拟浏览器「经网关」与「直连 TCP」两种访问方式。
# 重点验证 index.html 的 <base href> 与相对路径解析是否指向正确位置。
set -uo pipefail

PORT="${PORT:-8807}"
B="http://127.0.0.1:${PORT}"
P="/app/kwinkstock"
FAILED=0

chk() { # chk <描述> <期望> <实际>
  if [ "$2" = "$3" ]; then printf "  PASS  %s\n" "$1"
  else printf "  FAIL  %s\n        期望 %s / 实际 %s\n" "$1" "$2" "$3"; FAILED=$((FAILED+1)); fi
}

code() { curl -s -o /dev/null -w "%{http_code}" "$1"; }
base_of() { curl -s "$1" | grep -oE '<base[^>]*>' | head -1; }

echo "【一】经网关形态（页面在 ${P}/ 下）"
chk "首页可访问"            200 "$(code "$B$P")"
chk "首页 base 正确"        "<base href=\"${P}/\" />" "$(base_of "$B$P")"
chk "首页带尾斜杠可访问"    200 "$(code "$B$P/")"
chk "API health"            200 "$(code "$B$P/api/health")"
chk "API 素材列表"          200 "$(code "$B$P/api/assets?limit=1")"
chk "API 标签"              200 "$(code "$B$P/api/tags")"
chk "API 设置"              200 "$(code "$B$P/api/settings")"
chk "API 任务"              200 "$(code "$B$P/api/tasks")"
chk "SPA 深层路由"          200 "$(code "$B$P/tags")"

echo ""
echo "【二】直连 TCP 形态（页面在 / 下）"
chk "首页可访问"            200 "$(code "$B/")"
chk "首页 base 为根"        '<base href="/" />' "$(base_of "$B/")"
chk "API health"            200 "$(code "$B/api/health")"
chk "API 素材列表"          200 "$(code "$B/api/assets?limit=1")"
chk "SPA 深层路由"          200 "$(code "$B/tags")"

echo ""
echo "【三】静态资源"
JS=$(curl -s "$B$P" | grep -oE 'assets/index-[A-Za-z0-9_-]+\.js' | head -1)
chk "index.html 引用了 JS 资源" 1 "$(echo "$JS" | grep -c . )"
chk "该资源经网关可取"      200 "$(code "$B$P/$JS")"
chk "该资源直连可取"        200 "$(code "$B/$JS")"

# ⚠️ 缓存头必须分三档，否则浏览器会拿 304 空响应 / 一直用旧页面：
#    - 带内容哈希的 JS/CSS → immutable 长缓存（内容变了文件名就变，可永久缓存）
#    - 入口 index.html      → no-store（升级后必须回源，否则旧 HTML 会一直引用旧哈希资源）
# 曾因正则 /\.[0-9a-f]{8,}\./i 匹配不到 Vite 的 index-D2kFsddm.js，
# 所有资源落到默认 max-age=0+etag，浏览器条件请求拿 304（无 body），
# 前端 JSON.parse 失败 → 误报「后端未启动或无法访问」。
hdr() { curl -s -D - -o /dev/null "$1" | tr -d '\r' | grep -i "^cache-control:" | head -1 | sed 's/^[Cc]ache-[Cc]ontrol: *//'; }
echo ""
echo "【三-b】缓存策略"
chk "带哈希 JS 为 immutable"  "public, max-age=31536000, immutable" "$(hdr "$B$P/$JS")"
chk "入口 HTML 为 no-store"    "no-store, must-revalidate"              "$(hdr "$B$P")"
CSSN=$(curl -s "$B$P" | grep -oE 'assets/index-[A-Za-z0-9_-]+\.css' | head -1)
if [ -n "$CSSN" ]; then
  chk "带哈希 CSS 为 immutable" "public, max-age=31536000, immutable" "$(hdr "$B$P/$CSSN")"
fi
chk "入口 HTML 含 base 前缀"   1 "$(curl -s "$B$P" | grep -c "<base href=\"${P}/\"" )"

echo ""
echo "【四】base 解析后的相对路径（模拟浏览器）"
for rel in "api/health" "$JS"; do
  # 浏览器按 base 解析：new URL(rel, base) → 取 pathname
  # ⚠️ 注意：MSYS/Git Bash 会把形如 /app/xxx 的参数当成 Windows 路径改写成
  #    C:/Program Files/Git/app/xxx，必须用 MSYS_NO_PATHCONV=1 关掉，否则断言的是假路径。
  resolved=$(MSYS_NO_PATHCONV=1 node -e "
    const rel = process.argv[1], base = process.argv[2];
    console.log(new URL(rel, 'http://nas.local' + base).pathname);
  " "$rel" "${P}/")
  chk "相对 ${rel} → ${resolved}" 200 "$(code "http://127.0.0.1:${PORT}${resolved}")"
done

echo ""
if [ "$FAILED" -eq 0 ]; then echo "全部通过（${FAILED} 项失败）"; else echo "${FAILED} 项失败"; fi
exit "$FAILED"
