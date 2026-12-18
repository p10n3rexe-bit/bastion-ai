# syntax=docker/dockerfile:1
FROM node:22-bookworm-slim
WORKDIR /opt/bastion
# The website uses the Node standard library and Node 22 TypeScript stripping.
RUN --mount=type=bind,source=web/src,target=/bundle/web/src \
    --mount=type=bind,source=web/public,target=/bundle/web/public \
    --mount=type=bind,source=assets/icons,target=/bundle/icons \
    mkdir -p web assets/icons \
    && cp -R /bundle/web/src /bundle/web/public web/ \
    && cp /bundle/icons/*.svg assets/icons/ \
    && chown -R node:node web assets
USER node
ENV NODE_ENV=production PORT=3000
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=4s --start-period=5s CMD ["node","-e","fetch('http://127.0.0.1:' + process.env.PORT + '/healthz').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"]
CMD ["node","web/src/index.ts"]
