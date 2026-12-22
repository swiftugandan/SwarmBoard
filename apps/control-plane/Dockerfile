FROM node:22-slim AS builder
WORKDIR /app

COPY package.json ./
COPY apps/control-plane/package.json ./apps/control-plane/package.json
COPY apps/web/package.json ./apps/web/package.json
COPY evals/runner/package.json ./evals/runner/package.json
COPY packages/db-schemas/package.json ./packages/db-schemas/package.json
COPY packages/fx-runtime/package.json ./packages/fx-runtime/package.json
COPY packages/governance/package.json ./packages/governance/package.json
COPY packages/observability/package.json ./packages/observability/package.json
COPY packages/ports/package.json ./packages/ports/package.json
COPY packages/skills-sdk/package.json ./packages/skills-sdk/package.json
COPY packages/types/package.json ./packages/types/package.json
COPY services/git-http-proxy/package.json ./services/git-http-proxy/package.json
COPY services/s3-store/package.json ./services/s3-store/package.json
COPY services/tier1-unkernel/package.json ./services/tier1-unkernel/package.json

RUN npm install --no-audit --no-fund

COPY . .
RUN npm run build && npm prune --omit=dev

FROM node:22-slim AS runtime
WORKDIR /app

RUN apt-get update \
  && apt-get install -y --no-install-recommends git ca-certificates \
  && rm -rf /var/lib/apt/lists/* \
  && mkdir -p /app/.data \
  && chown -R node:node /app

COPY --from=builder --chown=node:node /app/package.json ./package.json
COPY --from=builder --chown=node:node /app/server.ts ./server.ts
COPY --from=builder --chown=node:node /app/dist ./dist
COPY --from=builder --chown=node:node /app/node_modules ./node_modules
COPY --from=builder --chown=node:node /app/.skills ./.skills
COPY --from=builder --chown=node:node /app/AGENTS.md ./AGENTS.md

ENV NODE_ENV=production
ENV PORT=3000
ENV SWARM_DATA_DIR=/app/.data

USER node
EXPOSE 3000
STOPSIGNAL SIGTERM

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/api/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "server.ts"]
