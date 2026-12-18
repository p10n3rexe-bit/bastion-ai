# syntax=docker/dockerfile:1
FROM node:22-bookworm-slim AS build
WORKDIR /build
RUN --mount=type=bind,source=package.json,target=/inputs/package.json \
    --mount=type=bind,source=package-lock.json,target=/inputs/package-lock.json \
    --mount=type=bind,source=tsconfig.json,target=/inputs/tsconfig.json \
    --mount=type=bind,source=src,target=/inputs/src \
    --mount=type=cache,target=/root/.npm \
    cp /inputs/package.json /inputs/package-lock.json /inputs/tsconfig.json ./ \
    && cp -R /inputs/src ./src \
    && npm ci --no-audit \
    && npm run build \
    && npm prune --omit=dev --no-audit

FROM node:22-bookworm-slim
# Bothost mounts the Git checkout over /app. Keep build artifacts outside it.
WORKDIR /opt/bastion
RUN --mount=type=bind,from=build,source=/build,target=/built \
    --mount=type=bind,source=prompts,target=/bundle/prompts \
    --mount=type=bind,source=config,target=/bundle/config \
    --mount=type=bind,source=assets,target=/bundle/assets \
    --mount=type=bind,source=scripts/entrypoint.sh,target=/bundle/entrypoint.sh \
    --mount=type=bind,source=scripts/start-stack.mjs,target=/bundle/start-stack.mjs \
    --mount=type=bind,source=scripts/healthcheck.mjs,target=/bundle/healthcheck.mjs \
    --mount=type=bind,source=web/src,target=/bundle/web/src \
    --mount=type=bind,source=web/public,target=/bundle/web/public \
    apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      ca-certificates chromium-headless-shell fonts-liberation fonts-dejavu-core tini util-linux \
    && rm -rf /var/lib/apt/lists/* \
    && cp -a /built/dist /built/node_modules /built/package.json /bundle/prompts /bundle/config /bundle/assets /opt/bastion/ \
    && mkdir -p /opt/bastion/scripts /opt/bastion/web \
    && cp -a /bundle/web/src /bundle/web/public /opt/bastion/web/ \
    && chmod -R a+rX /opt/bastion/web /opt/bastion/assets/icons \
    && install -m 644 /bundle/start-stack.mjs /opt/bastion/scripts/start-stack.mjs \
    && install -m 644 /bundle/healthcheck.mjs /opt/bastion/scripts/healthcheck.mjs \
    && install -m 755 /bundle/entrypoint.sh /usr/local/bin/bastion-entrypoint \
    && install -d -o node -g node -m 700 /app/data
ENV NODE_ENV=production DATABASE_PATH=/app/data/bot.sqlite \
    CHROMIUM_PATH=/usr/bin/chromium-headless-shell MAX_CONCURRENT_REQUESTS=2 MAX_CONCURRENT_RENDERS=1 \
    NODE_OPTIONS=--max-old-space-size=512 BASTION_HEARTBEAT=/tmp/bastion-heartbeat
STOPSIGNAL SIGTERM
HEALTHCHECK --interval=30s --timeout=5s --start-period=75s CMD ["node","scripts/healthcheck.mjs"]
ENTRYPOINT ["/usr/bin/tini","--","/usr/local/bin/bastion-entrypoint"]
CMD ["node","dist/index.js"]
