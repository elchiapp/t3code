# syntax=docker/dockerfile:1.7
FROM node:22-slim

# relay.mjs uses only Node.js built-ins (zero external packages).
# Strip npm, npx, corepack, and bundled node_modules completely so no package
# manager exists inside the runtime container.
RUN rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /opt/yarn*

ENV NODE_ENV=production \
    HOME=/tmp \
    TMPDIR=/tmp

WORKDIR /app
COPY --chmod=0555 relay.mjs /app/relay.mjs

WORKDIR /data
EXPOSE 8448
USER 10021:10021

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD ["node", "-e", "import('node:https').then(h=>h.get({host:'127.0.0.1',port:8448,path:'/health',rejectUnauthorized:false},r=>process.exit(r.statusCode===200?0:1)).on('error',()=>process.exit(1)))"]

ENTRYPOINT ["node", "/app/relay.mjs"]
