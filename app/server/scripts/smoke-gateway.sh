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
