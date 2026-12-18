FROM node:22-bookworm-slim AS build
WORKDIR /build
COPY package.json package-lock.json ./
RUN npm ci --no-audit
COPY tsconfig.json ./
COPY src/ ./src/
RUN npm run build && npm prune --omit=dev --no-audit

FROM node:22-bookworm-slim
# Bothost mounts the Git checkout over /app. Keep build artifacts outside it.
WORKDIR /opt/bastion
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      ca-certificates chromium-headless-shell fonts-liberation fonts-dejavu-core tini util-linux \
    && rm -rf /var/lib/apt/lists/* \
    && install -d -o node -g node -m 700 /app/data
COPY --from=build /build/dist ./dist/
COPY --from=build /build/node_modules ./node_modules/
COPY --from=build /build/package.json ./package.json
COPY prompts/ ./prompts/
COPY config/ ./config/
COPY assets/ ./assets/
COPY scripts/start-stack.mjs scripts/healthcheck.mjs ./scripts/
COPY web/src/ ./web/src/
COPY web/public/ ./web/public/
COPY scripts/entrypoint.sh /usr/local/bin/bastion-entrypoint
RUN chmod -R a+rX /opt/bastion/web /opt/bastion/assets/icons \
    && chmod 755 /usr/local/bin/bastion-entrypoint
ENV NODE_ENV=production DATABASE_PATH=/app/data/bot.sqlite \
    CHROMIUM_PATH=/usr/bin/chromium-headless-shell MAX_CONCURRENT_REQUESTS=2 MAX_CONCURRENT_RENDERS=1 \
    NODE_OPTIONS=--max-old-space-size=512 BASTION_HEARTBEAT=/tmp/bastion-heartbeat
STOPSIGNAL SIGTERM
HEALTHCHECK --interval=30s --timeout=5s --start-period=75s CMD ["node","scripts/healthcheck.mjs"]
ENTRYPOINT ["/usr/bin/tini","--","/usr/local/bin/bastion-entrypoint"]
CMD ["node","dist/index.js"]
