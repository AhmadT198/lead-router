# The mock services (model, HubSpot, Slack, Sheets, Gmail, follow-up channels) for CI, kind and the demo video.
#   docker build -f deploy/docker/mocks.Dockerfile -t lead-router-mocks .
FROM node:22-bookworm-slim AS build
WORKDIR /app
RUN corepack enable
COPY . .
RUN pnpm install --frozen-lockfile --filter "@lr/mocks..."

FROM gcr.io/distroless/nodejs22-debian12:nonroot
ENV NODE_ENV=production MOCKS_HOST=0.0.0.0 MOCKS_PORT=4010
COPY --from=build --chown=nonroot:nonroot /app /app
WORKDIR /app/mocks
EXPOSE 4010
CMD ["--import", "tsx", "src/main.ts"]
