FROM node:24-trixie-slim AS builder

ARG NPM_REGISTRY=https://registry.npmjs.org
ARG TARGETARCH
# 镜像形态：full（完整版：含 adb + 端侧视觉依赖 + Android 资产）| headless（纯无头轻量版：剥离 adb/视觉依赖/设备资产）
ARG PILOT_VARIANT=full

WORKDIR /app
# 优先仅拷贝根与各 workspace 清单执行 npm ci，避免日常改动源码击穿依赖安装缓存层
COPY package.json package-lock.json* tsconfig.base.json tsconfig.json ./
COPY apps/cli/package.json ./apps/cli/package.json
COPY apps/server/package.json ./apps/server/package.json
COPY apps/web/package.json ./apps/web/package.json
COPY packages/contracts/package.json ./packages/contracts/package.json
COPY packages/core/package.json ./packages/core/package.json
COPY packages/device-gateway/package.json ./packages/device-gateway/package.json
COPY packages/script-market/package.json ./packages/script-market/package.json
COPY packages/script-runner/package.json ./packages/script-runner/package.json
COPY packages/script-sdk/package.json ./packages/script-sdk/package.json
COPY packages/storage/package.json ./packages/storage/package.json
COPY packages/u2-client/package.json ./packages/u2-client/package.json
COPY tooling/package.json ./tooling/package.json

RUN npm config set registry "${NPM_REGISTRY}" && npm ci

COPY packages ./packages
COPY apps ./apps
COPY assets /tmp/assets-src

# 1. 构建全量产物（含 @pilot/web 静态资源）
# 2. 清空 @pilot/web 依赖后再 prune，避免把仅前端构建期需要的 lucide-react/react-dom/codemirror 带进运行镜像
# 3. 根据 PILOT_VARIANT 裁剪原生依赖与设备资产：
#    - headless：移除 sharp / @img，仅保留空 assets 目录，只校验 esbuild
#    - full：裁剪 Alpine musl 版 sharp，拷入 Android 资产并校验全部运行依赖
RUN npm run build \
    && node -e 'const fs=require("node:fs");for(const p of ["apps/web/package.json","tooling/package.json"]){const pkg=JSON.parse(fs.readFileSync(p,"utf8"));pkg.dependencies={};pkg.devDependencies={};fs.writeFileSync(p,JSON.stringify(pkg,null,2))}' \
    && npm prune --omit=dev \
    && rm -rf apps/web/node_modules tooling node_modules/@pilotlight-dev \
    && rm -rf apps/*/src apps/*/test packages/*/src packages/*/test apps/web/public apps/web/scripts apps/*/tsconfig* packages/*/tsconfig* apps/web/index.html apps/web/vite.config.ts apps/web/vitest.config.ts \
    && if [ "$PILOT_VARIANT" = "headless" ]; then \
         rm -rf node_modules/sharp node_modules/@img \
                packages/*/node_modules/sharp packages/*/node_modules/@img; \
         mkdir -p /app/assets; \
         node --input-type=module -e 'await Promise.all([import("esbuild"), import("impit"), import("ssh2"), import("./packages/script-runner/dist/index.js"), import("./apps/server/dist/index.js")])'; \
       else \
         rm -rf node_modules/@img/sharp-linuxmusl-* node_modules/@img/sharp-libvips-linuxmusl-*; \
         cp -a /tmp/assets-src /app/assets; \
         node --input-type=module -e 'await Promise.all([import("sharp"), import("esbuild"), import("impit"), import("ssh2"), import("./packages/script-runner/dist/index.js"), import("./apps/server/dist/index.js")])'; \
       fi \
    && rm -rf /tmp/assets-src

FROM node:24-trixie-slim

ARG PILOT_VARIANT=full

LABEL org.opencontainers.image.title="Pilotlight" \
      org.opencontainers.image.description="Self-hosted Android, iOS & Headless (no-device) automation platform with L2 sandboxed TypeScript scripts" \
      org.opencontainers.image.source="https://github.com/aidevjoe/pilotlight" \
      org.opencontainers.image.licenses="Apache-2.0"

RUN apt-get update && if [ "$PILOT_VARIANT" = "headless" ]; then \
      apt-get install -y --no-install-recommends ca-certificates; \
    else \
      apt-get install -y --no-install-recommends adb ca-certificates; \
    fi \
    && rm -rf /var/lib/apt/lists/* \
    && mkdir -p /data/runtime /app/assets \
    && chown -R node:node /data/runtime /app

WORKDIR /app
COPY --from=builder --chown=node:node /app/package.json ./
COPY --from=builder --chown=node:node /app/node_modules ./node_modules
COPY --from=builder --chown=node:node /app/packages ./packages
COPY --from=builder --chown=node:node /app/apps ./apps
COPY --from=builder --chown=node:node /app/assets ./assets

ENV NODE_ENV=production \
    PILOT_MODE=${PILOT_VARIANT} \
    PILOT_HOST=0.0.0.0 \
    PILOT_PORT=8765 \
    PILOT_RUNTIME_DIR=/data/runtime \
    # adb 会把 RSA 密钥生成在 $HOME/.android；放进持久卷，升级/重建容器后设备无需重新授权或配对
    HOME=/data/runtime/home \
    PILOT_ASSETS_DIR=/app/assets

EXPOSE 8765
VOLUME ["/data/runtime"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://localhost:' + (process.env.PILOT_PORT || 8765) + '/api/auth/state').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

USER node

CMD ["node", "apps/server/dist/index.js"]
