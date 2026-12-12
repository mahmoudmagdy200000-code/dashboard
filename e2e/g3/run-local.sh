#!/usr/bin/env bash
# Run from a Dashboard checkout with pnpm dependencies and e2e/npm dependencies installed.
set -euo pipefail
umask 077
suite=$(cd "$(dirname "$0")/.." && pwd)
frontend="$suite/../artifacts/mockup-sandbox"
backend=$(cd "${ASSAB_BACKEND_DIR:?set to the Backend checkout with Composer dependencies}" && pwd)
work=$(mktemp -d)
server=
vite=
cleanup() {
  if [[ -n "$server" ]]; then kill "$server" 2>/dev/null || true; fi
  if [[ -n "$vite" ]]; then kill "$vite" 2>/dev/null || true; fi
  wait || true
  rm -rf "$work"
}
trap cleanup EXIT
export ASSAB_E2E_MODE=isolated ASSAB_E2E_API_ORIGIN=http://127.0.0.1:18783 ASSAB_E2E_FRONTEND_URL=http://127.0.0.1:14183
export ASSAB_E2E_NAMESPACE="g3-$(openssl rand -hex 6)"
export ASSAB_E2E_FIXTURE_PASSWORD="$(openssl rand -hex 24)"
if [[ "${GITHUB_ACTIONS:-}" == true ]]; then
  echo "::add-mask::$ASSAB_E2E_FIXTURE_PASSWORD"
fi
export DB_CONNECTION=sqlite DB_DATABASE="$work/assab-e2e-g3.sqlite" DB_URL='' DATABASE_URL=''
export APP_ENV=local APP_DEBUG=false APP_KEY="base64:$(openssl rand -base64 32)" APP_URL="$ASSAB_E2E_API_ORIGIN"
export SESSION_DRIVER=array QUEUE_CONNECTION=sync CACHE_STORE=array BROADCAST_CONNECTION=log MAIL_MAILER=array
touch "$DB_DATABASE"
[[ ! -e "$backend/bootstrap/cache/config.php" ]] || { echo "Blocked by cached Laravel config."; exit 1; }
for url in "$ASSAB_E2E_API_ORIGIN" "$ASSAB_E2E_FRONTEND_URL"; do
  if curl --noproxy '*' -s -o /dev/null "$url"; then echo "G3 loopback port already in use."; exit 1; fi
done
(cd "$backend" && php artisan migrate --no-interaction >/dev/null)
ASSAB_E2E_PROCUREMENT_FIXTURE=1 php "$suite/scripts/isolated/bootstrap-local-fixture.php" "$backend" "$ASSAB_E2E_NAMESPACE" > "$work/fixture.json"
(cd "$backend" && exec php -S 127.0.0.1:18783 -t public public/index.php) > "$work/api.log" 2>&1 &
server=$!
(cd "$frontend" && API_PROXY_TARGET="$ASSAB_E2E_API_ORIGIN" VITE_API_BASE_URL=/api/v1 PORT=14183 exec node node_modules/vite/bin/vite.js --host 127.0.0.1 --strictPort) > "$work/vite.log" 2>&1 &
vite=$!
for url in "$ASSAB_E2E_API_ORIGIN/up" "$ASSAB_E2E_FRONTEND_URL/"; do
  for _ in $(seq 1 50); do
    kill -0 "$server" "$vite"
    if curl --noproxy '*' -fsS -o /dev/null "$url" 2>/dev/null; then break; fi
    sleep 0.2
  done
  curl --noproxy '*' -fsS -o /dev/null "$url"
done
export ASSAB_E2E_FIXTURE_MANIFEST="$work/fixture.json"
export ASSAB_E2E_COMPANY_ID="$(node -p 'require(process.env.ASSAB_E2E_FIXTURE_MANIFEST).companyId')"
export ASSAB_E2E_BRANCH_ID="$(node -p 'require(process.env.ASSAB_E2E_FIXTURE_MANIFEST).branchId')"
cd "$suite"
mkdir -p reports/g3
git -C "$backend" rev-parse HEAD > reports/g3/backend-sha.txt
git rev-parse HEAD > reports/g3/dashboard-sha.txt
exec_status=0
node_modules/.bin/playwright test --config=g3/playwright.config.ts "$@" || exec_status=$?
if [[ "$#" -eq 0 ]]; then
  ASSAB_E2E_UI=true ASSAB_E2E_G1_EMPLOYEE=1 ASSAB_E2E_REPORT_DIR=reports/employee-browser \
  node_modules/.bin/playwright test --project=regression --grep EMP-01-UI || exec_status=$?
fi
exit "$exec_status"
