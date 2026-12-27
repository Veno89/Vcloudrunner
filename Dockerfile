# The platform's own images: `api`, `worker` and `dashboard` share one install and build.
FROM node:22-alpine AS build
WORKDIR /workspace
ENV NEXT_TELEMETRY_DISABLED=1

COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/shared-types/package.json ./packages/shared-types/
COPY packages/project-analyzer/package.json ./packages/project-analyzer/
COPY apps/api/package.json ./apps/api/
COPY apps/worker/package.json ./apps/worker/
COPY apps/dashboard/package.json ./apps/dashboard/
RUN --mount=type=cache,target=/root/.npm npm ci --no-audit --no-fund

COPY packages ./packages
RUN npm run build -w @vcloudrunner/shared-types && npm run build -w @vcloudrunner/project-analyzer

FROM build AS build-api
COPY apps/api ./apps/api
RUN npm run build -w @vcloudrunner/api

FROM build AS build-worker
COPY apps/worker ./apps/worker
RUN npm run build -w @vcloudrunner/worker

FROM build AS build-dashboard
COPY apps/dashboard ./apps/dashboard
RUN npm run build -w @vcloudrunner/dashboard

FROM build AS production-packages
RUN --mount=type=cache,target=/root/.npm npm ci --omit=dev --no-audit --no-fund -w @vcloudrunner/api -w @vcloudrunner/worker \
  # The database for tests. npm keeps it, because Drizzle could use it as well.
  && rm -rf node_modules/@electric-sql \
  # Packages that need another version than the shared one are installed next to the app.
  && mkdir -p apps/api/node_modules apps/worker/node_modules

# What the finished images start from. FIXES_OF is the day of the last update: a new day installs the security fixes that
# the system got since the image of Node.js was made. The package managers only matter while building, and bring
# holes of their own.
FROM node:22-alpine AS runtime
ARG FIXES_OF
RUN apk upgrade --no-cache \
  && rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg /opt/yarn*

FROM runtime AS api
WORKDIR /workspace
ENV NODE_ENV=production
COPY --from=production-packages /workspace/node_modules ./node_modules
COPY --from=build /workspace/packages ./packages
COPY --from=production-packages /workspace/apps/api/node_modules ./apps/api/node_modules
COPY --from=build-api /workspace/apps/api/package.json ./apps/api/
COPY --from=build-api /workspace/apps/api/dist ./apps/api/dist
COPY apps/api/drizzle ./apps/api/drizzle
RUN mkdir -p /data/snapshots /data/backups && chown node:node /data/snapshots /data/backups
USER node
EXPOSE 4000
CMD ["node", "apps/api/dist/index.js"]

FROM runtime AS dashboard
WORKDIR /workspace
ENV NODE_ENV=production PORT=3001 HOSTNAME=0.0.0.0 NEXT_TELEMETRY_DISABLED=1
COPY --from=build-dashboard --chown=node:node /workspace/apps/dashboard/.next/standalone ./
COPY --from=build-dashboard --chown=node:node /workspace/apps/dashboard/.next/static ./apps/dashboard/.next/static
USER node
EXPOSE 3001
CMD ["node", "apps/dashboard/server.js"]

# The Docker CLI image already contains Git and BuildKit. Node comes from the matching Alpine image.
FROM docker:29-cli AS worker
ARG FIXES_OF
# nftables keeps applications out of the home network, see network-wall.ts.
RUN apk upgrade --no-cache && apk add --no-cache nftables
WORKDIR /workspace
ENV NODE_ENV=production
COPY --from=build /usr/local/bin/node /usr/local/bin/node
COPY --from=build /usr/lib/libstdc++.so.6 /usr/lib/libgcc_s.so.1 /usr/lib/
COPY --from=production-packages /workspace/node_modules ./node_modules
COPY --from=build /workspace/packages ./packages
COPY --from=production-packages /workspace/apps/worker/node_modules ./apps/worker/node_modules
COPY --from=build-worker /workspace/apps/worker/package.json ./apps/worker/
COPY --from=build-worker /workspace/apps/worker/dist ./apps/worker/dist
ENTRYPOINT []
CMD ["node", "apps/worker/dist/index.js"]
