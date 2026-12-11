FROM node:24-trixie-slim AS builder

ARG NPM_REGISTRY=https://registry.npmjs.org
ARG TARGETARCH

WORKDIR /app
COPY package.json package-lock.json* tsconfig.base.json tsconfig.json ./
COPY packages ./packages
COPY apps ./apps
# 1. 构建全量产物（含 @pilot/web 静态资源）
# 2. 清空 @pilot/web 依赖后再 prune，避免把仅前端构建期需要的 lucide-react/react-dom/codemirror 带进运行镜像
# 3. 按目标架构裁剪 onnxruntime-node（仅保留当前架构 Linux CPU 库，移除 win32/darwin/其他架构及 CUDA/TensorRT）
# 4. 清理 Debian glibc 环境下用不到的 Alpine musl 版 sharp 与源码/测试目录
RUN npm config set registry "${NPM_REGISTRY}" \
    && npm ci \
    && npm run build \
    && node -e 'const fs=require("node:fs"),p="apps/web/package.json",pkg=JSON.parse(fs.readFileSync(p,"utf8"));pkg.dependencies={};pkg.devDependencies={};fs.writeFileSync(p,JSON.stringify(pkg,null,2))' \
    && npm prune --omit=dev \
    && rm -rf apps/web/node_modules \
    && ARCH="${TARGETARCH:-$(dpkg --print-architecture)}" \
    && case "$ARCH" in amd64) ORT_ARCH=x64 ;; arm64) ORT_ARCH=arm64 ;; *) ORT_ARCH="$ARCH" ;; esac \
    && for ORT_BIN in node_modules/onnxruntime-node/bin/napi-*; do \
         [ -d "$ORT_BIN" ] || continue; \
         rm -rf "$ORT_BIN/win32" "$ORT_BIN/darwin"; \
         if [ -d "$ORT_BIN/linux" ]; then \
           find "$ORT_BIN/linux" -mindepth 1 -maxdepth 1 -type d ! -name "$ORT_ARCH" -exec rm -rf {} +; \
           if [ -d "$ORT_BIN/linux/$ORT_ARCH" ]; then \
             find "$ORT_BIN/linux/$ORT_ARCH" -maxdepth 1 -type f \( -name '*cuda*' -o -name '*tensorrt*' -o -name '*rocm*' -o -name '*migraphx*' -o -name '*openvino*' \) -delete; \
           fi; \
         fi; \
       done \
    && rm -rf node_modules/@img/sharp-linuxmusl-* node_modules/@img/sharp-libvips-linuxmusl-* \
    && rm -rf apps/*/src apps/*/test packages/*/src packages/*/test apps/web/public apps/web/docs apps/web/scripts apps/*/tsconfig* packages/*/tsconfig* apps/web/index.html apps/web/vite.config.ts apps/web/vitest.config.ts \
    && node --input-type=module -e 'await Promise.all([import("onnxruntime-node"), import("sharp"), import("esbuild")])'

FROM node:24-trixie-slim

LABEL org.opencontainers.image.title="Pilotlight" \
      org.opencontainers.image.description="Self-hosted Android, iOS & Headless (no-device) automation platform with L2 sandboxed TypeScript scripts" \
      org.opencontainers.image.source="https://github.com/aidevjoe/pilotlight" \
      org.opencontainers.image.licenses="Apache-2.0"

RUN apt-get update && apt-get install -y --no-install-recommends \
      adb \
      ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && mkdir -p /data/runtime/models /app \
    && chown -R node:node /data/runtime /app

WORKDIR /app
COPY --from=builder --chown=node:node /app/package.json ./
COPY --from=builder --chown=node:node /app/node_modules ./node_modules
COPY --from=builder --chown=node:node /app/packages ./packages
COPY --from=builder --chown=node:node /app/apps ./apps
COPY --chown=node:node assets ./assets

ENV NODE_ENV=production \
    PILOT_HOST=0.0.0.0 \
    PILOT_PORT=8765 \
    PILOT_RUNTIME_DIR=/data/runtime \
    PILOT_ASSETS_DIR=/app/assets \
    PILOT_WEB_DIST_DIR=/app/apps/web/dist \
    PILOT_ONNX_THREADS=4 \
    PILOT_REQUIRE_AUTH=true

EXPOSE 8765
VOLUME ["/data/runtime"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://localhost:' + (process.env.PILOT_PORT || 8765) + '/api/auth/state').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

USER node

CMD ["node", "apps/server/dist/index.js"]
