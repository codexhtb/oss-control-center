#!/bin/sh
# Frontend-only promotion: preserve API, worker, databases and all transport settings.
set -eu
cd "$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"
expected=${1:?Pass the DEV-tested and pushed commit}
test "$(git rev-parse HEAD)" = "$expected"
test "$(git rev-parse origin/main)" = "$expected"
git diff --quiet
git diff --cached --quiet
release() {
  docker compose --env-file .env.dev -p oss-control-dev \
    -f compose.dev.yaml -f compose.telegram.dev.yaml -f compose.telegram-t2.dev.yaml \
    -f compose.monitoring.dev.yaml -f compose.bdcom.dev.yaml \
    -f compose.subscriber-cabinet-management.yaml "$@"
}
unchanged() {
  docker inspect oss-control-dev-api-1 oss-control-dev-telegram_poller-1 \
    oss-control-dev-postgres-1 oss-control-dev-bdcom_tunnel_proxy-1 \
    oss-control-center-api-1 oss-control-center-postgres-1 \
    oss-cabinet-dev-cabinet_api-1 --format '{{.Id}}'
}
new_image=$(docker image inspect oss-subscriber-state-web:tested --format '{{.Id}}')
test "$(docker inspect oss-cabinet-dev-cabinet_web-1 --format '{{.Image}}')" = "$new_image"
test "$(docker inspect oss-cabinet-dev-cabinet_web-1 --format '{{.State.Health.Status}}')" = healthy
before=$(unchanged)
rollback_image="oss-subscriber-state-web:rollback-$(date -u +%Y%m%dT%H%M%SZ)"
docker tag "$(docker inspect oss-control-dev-web-1 --format '{{.Image}}')" "$rollback_image"
printf 'Rollback image: %s\n' "$rollback_image"
rollback() {
  trap - EXIT HUP INT TERM
  docker tag "$rollback_image" oss-control-dev-web:local
  release up -d --no-deps --wait --wait-timeout 90 web
  test "$(unchanged)" = "$before"
  printf 'Frontend rollback completed.\n' >&2
  exit 1
}
trap rollback EXIT HUP INT TERM
docker tag "$new_image" oss-control-dev-web:local
release up -d --no-deps --wait --wait-timeout 90 web
test "$(docker inspect oss-control-dev-web-1 --format '{{.Image}}')" = "$new_image"
curl --fail --silent --show-error --resolve sd.oss-ab.net:443:172.17.7.2 \
  https://sd.oss-ab.net/api/v1/health/ready >/dev/null
for path in /tickets /api/v1/users /api/v1/subscriber-lookups; do
  status=$(curl --silent --show-error --resolve sd.oss-ab.net:8443:172.17.7.2 \
    -o /dev/null -w '%{http_code}' "https://sd.oss-ab.net:8443$path")
  test "$status" = 403
done
.venv/bin/python dev/run_subscriber_state_browser.py --prod
test "$(unchanged)" = "$before"
trap - EXIT HUP INT TERM
printf 'PROD frontend healthy; browser acceptance passed; other containers unchanged.\n'
