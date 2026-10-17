# Dockerfile —— kwinkstock 素材库（构建上下文 = app/）
#
# 关键约定：
#   1. ARG BASE_IMAGE 留切换口：NAS 拉不动 Docker Hub 时换国内镜像站
#      （如 docker.m.daocloud.io/library/node:22-bookworm-slim），不改 Dockerfile 主体
#   2. apt / npm 走国内源（清华），避免 NAS 国内网络构建超时
#   3. 全部依赖【构建期】装进镜像，运行期不联网装包
#   4. ffmpeg + ffprobe 构建期装；sharp 自带各架构 prebuilt 二进制（npm ci 时按平台拉取）
#   5. 双形态：SOCKET_PATH 非空 → 监听 Unix Socket（fnOS 网关）；为空 → TCP（第三方 NAS / 本地）
#   6. HOME 指向可写目录（sharp 缓存等需要）
ARG BASE_IMAGE=node:22-bookworm-slim
FROM ${BASE_IMAGE}

# ffmpeg/ffprobe：缩略图抽帧、波形图、按需转码都需要；
# fonts-wqy-microhei：中文 PDF/字体样张渲染不出豆腐块
RUN set -eux; \
    if [ -f /etc/apt/sources.list.d/debian.sources ]; then \
      sed -i 's|deb.debian.org|mirrors.tuna.tsinghua.edu.cn|g; s|security.debian.org|mirrors.tuna.tsinghua.edu.cn|g' /etc/apt/sources.list.d/debian.sources; \
    elif [ -f /etc/apt/sources.list ]; then \
      sed -i 's|deb.debian.org|mirrors.tuna.tsinghua.edu.cn|g; s|security.debian.org|mirrors.tuna.tsinghua.edu.cn|g' /etc/apt/sources.list; \
    fi; \
    apt-get update && apt-get install -y --no-install-recommends \
      ffmpeg \
      fonts-wqy-microhei \
      ca-certificates \
    && rm -rf /var/lib/apt/lists/*

ENV HOME=/tmp \
    NODE_ENV=production \
    NPM_CONFIG_REGISTRY=https://registry.npmmirror.com \
    DATA_DIR=/data \
    LIBRARY_ROOT=/library \
    GATEWAY_PREFIX=/app/kwinkstock

WORKDIR /srv

# 先装依赖再拷源码：改代码不重装依赖，充分利用构建缓存
COPY server/package*.json /srv/server/
# better-sqlite3 在多数平台直接用 prebuilt，但缺 prebuilt 时会回落到 node-gyp 现场编译，
# 因此工具链必须【在 npm 安装阶段就位】，装完再删。
# ⚠️ 上一版把工具链放在同一层里 apt-get purge，构建日志显示 better-sqlite3 目录下
#    只有 LICENSE/README/binding.gyp、缺 build/Release/*.node → 运行时报
#    "Cannot find module '/srv/server/dist/index.js'"，fnOS 反复重启卡在 80%。
RUN set -eux; \
    apt-get update; \
    apt-get install -y --no-install-recommends python3 make g++ ca-certificates; \
    cd /srv/server; \
    npm ci --omit=dev --no-audit --no-fund; \
    # 必须验证原生模块真的可加载：build 失败时 npm ci 可能仍返回 0（走了 fallback 分支）
    node -e "require('better-sqlite3'); require('sharp'); console.log('native modules OK')"

# 拷后端【编译产物】。fpk 包内不含 src/（被 slim 排除），dist 是运行必需，
# 这里显式校验存在性，缺失就让构建失败，而不是留到运行时才崩。
COPY server/dist/ /srv/server/dist/
RUN set -eux; \
    test -f /srv/server/dist/index.js || { echo "FATAL: server/dist/index.js 缺失——打包时未生成构建产物" >&2; exit 1; }; \
    ls /srv/server/dist | head -20

# 删编译工具链：必须在原生模块【构建成功并自检通过】之后，才能 purge。
# 否则等于把刚编出来的 .node 依赖链一起废掉。
RUN set -eux; \
    apt-get purge -y python3 make g++; \
    apt-get autoremove -y; \
    rm -rf /var/lib/apt/lists/*

# 前端产物：由构建脚本提前生成 app/web/dist 打进镜像
COPY web/dist/ /srv/web/dist/
RUN test -f /srv/web/dist/index.html || { echo "FATAL: web/dist/index.html 缺失" >&2; exit 1; }

# 创建挂载点（属主留给运行时；应用层 DATA_DIR 不可写时降级到 /tmp）
RUN mkdir -p /data/thumbs /data/proxy /library

EXPOSE 8787

# 双形态入口：有 SOCKET_PATH 走网关 Unix Socket；否则 TCP（第三方 NAS / 本地开发）
# shell 形式是为了在运行时展开环境变量
CMD ["sh", "-c", "if [ -n \"$SOCKET_PATH\" ]; then \
      exec node server/dist/index.js; \
    else \
      exec env PORT=${PORT:-8787} node server/dist/index.js; \
    fi"]