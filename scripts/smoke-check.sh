#!/usr/bin/env bash
# Read-only production check: is the API deployed, routed, enforcing auth, and
# reachable from the web app's origin? Usage: scripts/smoke-check.sh [api] [web]
set -uo pipefail
API="${1:-https://api.maibanc.app}"
WEB="${2:-https://www.maibanc.app}"
failed=0

check() { # name, expected, actual
  if [[ "$3" == "$2" ]]; then echo "ok    $1"; else echo "FAIL  $1 (expected $2, got ${3:-nothing})"; failed=1; fi
}
status() { curl -s -o /dev/null -m 15 --retry 2 --retry-delay 5 -w '%{http_code}' "$@"; }

check "web app loads" 200 "$(status "$WEB/")"
check "API health" 200 "$(status "$API/health")"
check "API requires sign-in" 401 "$(status "$API/api/accounts")"
check "webhook rejects unsigned calls" 401 "$(status -X POST -H 'Content-Type: application/json' -d '{}' "$API/api/plaid/webhook")"
check "CORS allows the web app" "$WEB" "$(curl -s -m 15 -D - -o /dev/null -X OPTIONS "$API/api/imports/preview" \
  -H "Origin: $WEB" -H 'Access-Control-Request-Method: POST' | tr -d '\r' | awk 'tolower($1)=="access-control-allow-origin:"{print $2}')"
exit $failed
