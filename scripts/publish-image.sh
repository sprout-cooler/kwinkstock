#!/usr/bin/env bash
# 发布 kwinkstock 官方镜像到 Docker Hub。
#
#   bash scripts/publish-image.sh
#
# 版本号唯一来源是 manifest 的 version=，与 fpk 版本强绑定，避免镜像与安装包漂移。
# 前置：本机已 docker login；dist 产物已由前端/后端 build 生成。
# 可选环境变量：KS_IMAGE（默认 kwink/kwinkstock）、BASE_IMAGE（默认 node:22-bookworm-slim）。
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

IMAGE="${KS_IMAGE:-kwink/kwinkstock}"
BASE="${BASE_IMAGE:-node:22-bookworm-slim}"
VER="$(grep -m1 '^version=' manifest | cut -d= -f2 | tr -d '\r[:space:]')"

if [ -z "$VER" ]; then
  echo "无法从 manifest 读取版本" >&2
  exit 1
fi

for f in app/server/dist/index.js app/web/dist/index.html; do
  if [ ! -f "$f" ]; then
    echo "缺少构建产物 $f：请先构建后端与前端（npm run build）" >&2
    exit 1
  fi
done

if ! docker info >/dev/null 2>&1; then
  echo "Docker 守护进程不可用，请先启动 Docker Desktop" >&2
  exit 1
fi

# 基础镜像优先复用本地副本：本机曾出现构建期向 Docker Hub 取 token 时 TLS 握手超时。
# 只有本地不存在时才尝试拉取，避免已有镜像仍被网络阻断阻塞发布。
if docker image inspect "$BASE" >/dev/null 2>&1; then
  echo "==> 基础镜像已存在本地，跳过拉取: $BASE"
else
  docker pull "$BASE"
fi

echo "==> 构建 $IMAGE:$VER (base=$BASE)"
docker build \
  --build-arg BASE_IMAGE="$BASE" \
  -f app/docker/Dockerfile \
  -t "$IMAGE:$VER" -t "$IMAGE:latest" \
  app

publish_tag() {
  local ref="$1"
  echo "==> 推送 $ref"
  local out
  if ! out="$(docker push "$ref" 2>&1)"; then
    printf '%s\n' "$out" >&2
    exit 1
  fi
  printf '%s\n' "$out"

  local pushed pulled repo
  repo="${ref%:*}"
  pushed="$(printf '%s\n' "$out" | sed -n 's/.*digest:[[:space:]]*\(sha256:[0-9a-f]\{64\}\).*/\1/p' | tail -n1)"
  if ! docker pull "$ref" >/dev/null 2>&1; then
    echo "远端回读失败：无法拉取 $ref" >&2
    exit 1
  fi
  pulled="$(docker inspect "$ref" --format '{{range .RepoDigests}}{{println .}}{{end}}' \
    | awk -F@ -v r="$repo" '$1==r {print $2; exit}')"

  if [ -z "$pulled" ]; then
    echo "远端回读失败：$ref 没有 RepoDigest" >&2
    exit 1
  fi
  if [ -n "$pushed" ] && [ "$pushed" != "$pulled" ]; then
    echo "远端回读 digest 与推送输出不一致：$pushed / $pulled" >&2
    exit 1
  fi
  echo "    远端回读 digest: $pulled"
}

publish_tag "$IMAGE:$VER"
publish_tag "$IMAGE:latest"

echo "完成：$IMAGE:$VER 与 :latest"
echo "部署：docker compose -f deploy/docker-compose.hub.yaml up -d"
