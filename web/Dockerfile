FROM node:22-bookworm-slim
WORKDIR /opt/bastion
# The website uses the Node standard library and Node 22 TypeScript stripping.
COPY --chown=node:node web/src/ ./web/src/
COPY --chown=node:node web/public/ ./web/public/
COPY --chown=node:node assets/icons/*.svg ./assets/icons/
USER node
ENV NODE_ENV=production PORT=3000
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=4s --start-period=5s CMD ["node","-e","fetch('http://127.0.0.1:' + process.env.PORT + '/healthz').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"]
CMD ["node","web/src/index.ts"]
