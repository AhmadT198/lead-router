# The worker image: BullMQ consumers, the HubSpot batcher and the sweeper. Runs TypeScript through tsx, the same
# way as in development, so there is no separate build to drift. Final stage: distroless, non-root, no shell.
#   docker build -f deploy/docker/worker.Dockerfile -t lead-router-worker .
FROM node:22-bookworm-slim AS build
WORKDIR /app
# OpenSSL lets Prisma pick the engine for the runtime image (Debian 12, OpenSSL 3); without it, it fetches the 1.1 one.
# The image also runs the migrations (`prisma migrate deploy`), which need that engine.
RUN apt-get update && apt-get install -y --no-install-recommends openssl && rm -rf /var/lib/apt/lists/* && corepack enable
COPY . .
# The worker and the workspace packages it uses; db's postinstall generates the Prisma client.
RUN pnpm install --frozen-lockfile --filter "@lr/worker..." \
 && pnpm --filter @lr/db generate

FROM gcr.io/distroless/nodejs22-debian12:nonroot
ENV NODE_ENV=production
COPY --from=build --chown=nonroot:nonroot /app /app
WORKDIR /app/apps/worker
EXPOSE 9464
CMD ["--import", "tsx", "src/main.ts"]
