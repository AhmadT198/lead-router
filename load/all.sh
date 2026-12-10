#!/usr/bin/env bash
# Every load run in load/results.md, in order. Needs the web app on :3000, the mocks on :4010 and `pnpm infra:up`;
# the worker image is built first. Stops at the first run that fails verification.
set -euo pipefail
cd "$(dirname "$0")/.."
pnpm -s load:image
for w in 1 2 4; do
  pnpm -s load:run --workers "$w" --rate 50 --people 3000 --resends 0 --cross 0 --label "throughput, $w worker(s), 50/s for 60 s"
done
pnpm -s load:run --workers 4 --rate 100 --label "burst, 4 workers"
pnpm -s load:run --workers 4 --rate 100 --kill-after 5 --label "burst, 4 workers, one killed at 5 s"
docker compose -f infra/docker-compose.yml --env-file .env --profile load stop worker
