FROM node:24-slim AS builder

ARG NPM_REGISTRY=https://registry.npmjs.org

WORKDIR /app
COPY package.json package-lock.json* tsconfig.base.json tsconfig.json ./
COPY packages ./packages
COPY apps ./apps
# 构建完成后裁剪 devDependencies（剔除 typescript / vitest / vite / biome 等），大幅缩减运行镜像体积
RUN npm config set registry "${NPM_REGISTRY}" \
    && npm ci \
    && npm run build \
    && npm prune --omit=dev

FROM node:24-slim

LABEL org.opencontainers.image.title="Pilotlight" \
      org.opencontainers.image.description="Multi-device (Android + iOS) automation and sandboxed script platform" \
      org.opencontainers.image.source="https://github.com/aidevjoe/pilotlight" \
      org.opencontainers.image.licenses="Apache-2.0"

RUN apt-get update && apt-get install -y --no-install-recommends \
      android-tools-adb \
      ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && mkdir -p /data/runtime/models

WORKDIR /app
COPY --from=builder /app/package.json ./
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/packages ./packages
COPY --from=builder /app/apps ./apps
COPY assets ./assets

RUN chown -R node:node /data/runtime /app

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
