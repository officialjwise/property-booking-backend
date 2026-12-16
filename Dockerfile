# syntax=docker/dockerfile:1

# Debian rather than Alpine on purpose: argon2 ships prebuilt bindings for
# linux-x64-glibc, and on musl it would have to compile from source with a
# toolchain this image does not carry.
FROM node:22-bookworm-slim AS builder

ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable

WORKDIR /repo

# Manifests first, so a change to source does not invalidate the install layer.
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY packages/contracts/package.json packages/contracts/
COPY apps/api/package.json apps/api/
RUN pnpm install --frozen-lockfile

COPY . .

# `/health/info` and the OpenAPI document report the version in
# apps/api/package.json, which the repository keeps at 0.1.0: only the release
# workflow stamps it from the tag, and the build context carries no .git to read
# a tag from. So an image built from a tagged commit reported 0.1.0. Pass the
# version being built, as the release workflow would stamp it:
#
#   docker build --build-arg APP_VERSION=0.8.0 -t pmtp-api:0.8.0 .
#
# Left empty, nothing is stamped and the image reports 0.1.0, as a build from
# main should. Stamped after the install layer, so it never invalidates it.
ARG APP_VERSION=
RUN if [ -n "$APP_VERSION" ]; then \
      node -e " \
        const v = process.env.APP_VERSION; \
        if (!/^\d+\.\d+\.\d+$/.test(v)) { console.error('APP_VERSION must be major.minor.patch, got ' + v); process.exit(1); } \
        const fs = require('node:fs'); \
        for (const f of ['package.json', 'apps/api/package.json', 'packages/contracts/package.json']) { \
          const p = JSON.parse(fs.readFileSync(f, 'utf8')); p.version = v; \
          fs.writeFileSync(f, JSON.stringify(p, null, 2) + '\n'); \
        }"; \
    fi

# The contracts package must be built before the API compiles against it.
RUN pnpm --filter "./packages/*" build && pnpm --filter @pmtp/api build

# tsc leaves `@/...` in the emitted JavaScript; tsc-alias rewrites it during the
# build above. Fail here rather than at runtime if that step is ever dropped.
RUN if grep -rq 'require("@/' apps/api/dist; then \
      echo 'dist contains unresolved @/ requires; tsc-alias did not run' >&2; \
      exit 1; \
    fi

# A self-contained production tree: prod dependencies only, the workspace
# contracts package resolved into node_modules, no ts-node, no test runner.
# --legacy is required from pnpm 10 unless the workspace injects packages.
RUN pnpm --filter @pmtp/api deploy --prod --legacy /out


FROM node:22-bookworm-slim AS runtime

ENV NODE_ENV=development \
    PORT=3000
WORKDIR /app

# Only what runs. `pnpm deploy` also copies src, test and the vitest configs,
# which have no business in a running container.
COPY --from=builder --chown=node:node /out/node_modules ./node_modules
COPY --from=builder --chown=node:node /out/dist ./dist
COPY --from=builder --chown=node:node /out/package.json ./package.json

USER node
EXPOSE 3000

# No curl in this image, so ask Node. Coolify also health-checks over HTTP,
# which is the check that matters; this one covers `docker run` on its own.
HEALTHCHECK --interval=15s --timeout=5s --start-period=40s --retries=5 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/v1/health/ready').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "dist/main.js"]
