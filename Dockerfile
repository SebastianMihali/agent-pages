# syntax=docker/dockerfile:1

FROM node:24.22.1-bookworm-slim AS build

RUN apt-get update \
    && apt-get install --yes --no-install-recommends g++ make python3 \
    && rm -rf /var/lib/apt/lists/*

RUN npm install --global pnpm@11.5.0

WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile

# Visitor countries for statistics: DB-IP Lite (CC BY 4.0), refreshed on every image build.
COPY scripts/download-geoip.ts ./scripts/
RUN node scripts/download-geoip.ts /app/geoip/dbip-country-lite.mmdb

COPY tsconfig.json vite.config.ts ./
COPY src ./src
RUN pnpm build

FROM node:24.22.1-bookworm-slim AS runtime

ENV DATA_DIR=/data \
    GEOIP_DATABASE_PATH=/app/geoip/dbip-country-lite.mmdb \
    HOST=0.0.0.0 \
    NODE_ENV=production \
    PORT=3000

WORKDIR /app

COPY --from=build --chown=node:node /app/.output ./.output
COPY --from=build /app/geoip ./geoip
# The password helper runs from the image, so an installation needs no host Node.
COPY scripts/password-hash.ts ./scripts/
COPY src/server/auth/password.ts ./src/server/auth/

RUN mkdir /data && chown node:node /data

USER node

EXPOSE 3000
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || '3000') + '/health/ready').then((response) => { if (!response.ok) process.exit(1) }).catch(() => process.exit(1))"]

CMD ["node", ".output/server/index.mjs"]
