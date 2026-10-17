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
# better-sqlite3 需要编译工具链（node-gyp），装完即删，减小镜像
COPY server/package*.json /srv/server/package.json
RUN set -eux; \
    apt-get update && apt-get install -y --no-install-recommends python3 make g++ \
    && rm -rf /var/lib/apt/lists/*; \
    cd /srv/server && npm ci --omit=dev || npm install --omit=dev; \
    cd /srv && apt-get purge -y python3 make g++ && apt-get autoremove -y; \
    rm -rf /var/lib/apt/lists/*

COPY server/ /srv/server/

# 前端产物：由构建脚本提前生成 app/web/dist 打进镜像
COPY web/dist/ /srv/web/dist/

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