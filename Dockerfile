# 镜像形态：full（完整版：含 adb + 端侧视觉依赖 + Android 资产）| headless（纯无头轻量版：剥离 adb/视觉依赖/设备资产）
ARG PILOT_VARIANT=full

# 公共构建阶段（与 PILOT_VARIANT 无关），使同架构构建 full 与 headless 时 100% 复用 npm ci 与前端/TS 编译层
FROM node:24-trixie-slim AS base-builder

ARG NPM_REGISTRY=https://registry.npmjs.org
ARG TARGETARCH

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

RUN --mount=type=cache,id=npm-${TARGETARCH},target=/root/.npm \
    npm config set registry "${NPM_REGISTRY}" \
    && npm ci --prefer-offline --no-audit --no-fund

COPY packages ./packages
COPY apps ./apps

# 1. 构建全量产物（含 @pilot/web 静态资源）
# 2. 清空 @pilot/web 与 tooling 依赖后再 prune，避免把仅构建期依赖带进运行镜像
# 3. 清理源码、测试、类型声明与 Alpine musl 版 sharp；保留 *.js.map 以维持服务端报错堆栈源码行号
RUN npm run build \
    && node -e 'const fs=require("node:fs");for(const p of ["apps/web/package.json","tooling/package.json"]){const pkg=JSON.parse(fs.readFileSync(p,"utf8"));pkg.dependencies={};pkg.devDependencies={};fs.writeFileSync(p,JSON.stringify(pkg,null,2))}' \
    && npm prune --omit=dev \
    && rm -rf apps/web/node_modules tooling node_modules/@pilotlight-dev \
    && rm -rf apps/*/src apps/*/test packages/*/src packages/*/test \
              apps/web/public apps/web/scripts apps/*/tsconfig* packages/*/tsconfig* \
              apps/web/index.html apps/web/vite.config.ts apps/web/vitest.config.ts \
    && rm -rf node_modules/@img/sharp-linuxmusl-* node_modules/@img/sharp-libvips-linuxmusl-* \
    && find apps packages -type f \( -name '*.d.ts' -o -name '*.d.ts.map' -o -name '*.tsbuildinfo' \) ! -path 'packages/script-sdk/dist/types.d.ts' -delete \
    && find node_modules -type f \( -name '*.d.ts' -o -name '*.d.ts.map' -o -name '*.tsbuildinfo' -o -name 'CHANGELOG.md' -o -name 'README.md' \) -delete

# 变体组装层：仅包含 full / headless 各自极小的差异步，不重跑编译
FROM base-builder AS variant-full
COPY assets /app/assets
RUN node --input-type=module -e 'await Promise.all([import("sharp"), import("esbuild"), import("impit"), import("ssh2"), import("./packages/script-runner/dist/index.js"), import("./apps/server/dist/index.js")])'

FROM base-builder AS variant-headless
RUN rm -rf node_modules/sharp node_modules/@img \
           packages/*/node_modules/sharp packages/*/node_modules/@img \
    && mkdir -p /app/assets \
    && node --input-type=module -e 'await Promise.all([import("esbuild"), import("impit"), import("ssh2"), import("./packages/script-runner/dist/index.js"), import("./apps/server/dist/index.js")])'

FROM variant-${PILOT_VARIANT} AS selected-variant

FROM node:24-trixie-slim AS runtime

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
# 按变动频率从低到高分层拷贝，最大化下游拉取更新时的层复用
COPY --from=selected-variant --chown=node:node /app/package.json ./
COPY --from=selected-variant --chown=node:node /app/assets ./assets
COPY --from=selected-variant --chown=node:node /app/node_modules ./node_modules
COPY --from=selected-variant --chown=node:node /app/packages ./packages
COPY --from=selected-variant --chown=node:node /app/apps ./apps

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

HEALTHCHECK --interval=60s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "require('node:http').get({hostname:'localhost',port:Number(process.env.PILOT_PORT)||8765,path:'/api/auth/state',timeout:4000},r=>{r.resume();process.exit(r.statusCode>=200&&r.statusCode<300?0:1)}).on('error',()=>process.exit(1)).on('timeout',()=>process.exit(1))"

USER node

CMD ["node", "apps/server/dist/index.js"]
