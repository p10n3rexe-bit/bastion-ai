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
      ca-certificates chromium-headless-shell chromium chromium-sandbox fonts-liberation fonts-dejavu-core tini util-linux procps \
      xvfb xauth x11vnc xdotool x11-utils novnc websockify \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --system --gid 10001 bastion-browser \
    && useradd --system --no-create-home --uid 10001 --gid 10001 bastion-browser \
    && install -d -o node -g node -m 700 /app/data
COPY --from=build /build/dist ./dist/
COPY --from=build /build/node_modules ./node_modules/
COPY --from=build /build/package.json ./package.json
COPY prompts/ ./prompts/
COPY config/ ./config/
COPY config/browser-policy.json /etc/chromium/policies/managed/bastion-browser.json
COPY assets/ ./assets/
COPY scripts/start-stack.mjs scripts/healthcheck.mjs scripts/start-browser-gateway.mjs scripts/browser-gateway.mjs scripts/browser-runtime.mjs scripts/browser-smoke.mjs ./scripts/
COPY web/src/ ./web/src/
COPY web/public/ ./web/public/
COPY scripts/entrypoint.sh /usr/local/bin/bastion-entrypoint
RUN chown root:bastion-browser /etc/chromium/policies/managed /etc/chromium/policies/managed/bastion-browser.json \
    && chmod 750 /etc/chromium/policies/managed \
    && chmod 640 /etc/chromium/policies/managed/bastion-browser.json \
    && chmod -R a+rX /opt/bastion/web /opt/bastion/assets/icons \
    && chmod 755 /usr/local/bin/bastion-entrypoint
ENV NODE_ENV=production DATABASE_PATH=/app/data/bot.sqlite \
    CHROMIUM_PATH=/usr/bin/chromium-headless-shell MAX_CONCURRENT_RENDERS=1 \
    NODE_OPTIONS=--max-old-space-size=512 BASTION_HEARTBEAT=/tmp/bastion-heartbeat
EXPOSE 3000
STOPSIGNAL SIGTERM
HEALTHCHECK --interval=30s --timeout=5s --start-period=75s CMD ["node","scripts/healthcheck.mjs"]
ENTRYPOINT ["/usr/bin/tini","--","/usr/local/bin/bastion-entrypoint"]
CMD ["node","dist/index.js"]
