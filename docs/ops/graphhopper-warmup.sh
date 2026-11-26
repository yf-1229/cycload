#!/usr/bin/env bash
# Warm GraphHopper after a restart.
#
# The first request against a freshly started instance with the maximum 50
# report areas measured 2261 ms (spike §4), above the 1.5 s budget; the warm p95
# is 892.7 ms. Three representative routes published in the same spike exercise
# the code paths the Worker uses.
set -euo pipefail

BASE_URL="${GH_BASE_URL:-http://127.0.0.1:8989}"
HEALTH_URL="${GH_HEALTH_URL:-http://127.0.0.1:8990/health}"
WAIT_SECONDS="${GH_WARMUP_WAIT_SECONDS:-60}"

deadline=$(( SECONDS + WAIT_SECONDS ))
until curl -fsS --max-time 2 -o /dev/null "$HEALTH_URL"; do
  if (( SECONDS >= deadline )); then
    echo "graphhopper-warmup: health endpoint unreachable after ${WAIT_SECONDS}s" >&2
    exit 1
  fi
  sleep 1
done

# Fixed spike coordinates, never user data. GraphHopper takes [lng, lat].
warm() {
  local name="$1" points="$2" model="$3"
  local payload started finished status millis
  payload=$(printf '{"points":%s,"profile":"bike","ch.disable":true,"points_encoded":false,"instructions":true,"custom_model":%s}' "$points" "$model")
  started=$(date +%s%3N)
  status=$(curl -sS --max-time 60 -o /dev/null -w '%{http_code}' \
    -H 'Content-Type: application/json' -X POST "$BASE_URL/route" --data "$payload" || true)
  finished=$(date +%s%3N)
  millis=$(( finished - started ))
  echo "graphhopper-warmup: ${name} HTTP ${status:-000} ${millis}ms"
  [[ "$status" == "200" ]]
}

# §5.3 comfort rules only: the Worker must never repeat bike.json's own rules,
# or GraphHopper merges them twice (spike §12) and the route changes.
COMFORT='{"priority":[{"if":"surface == GRAVEL || surface == DIRT || surface == GRASS || surface == SAND || surface == UNPAVED","multiply_by":0.5},{"if":"smoothness == BAD || smoothness == VERY_BAD || smoothness == IMPASSABLE","multiply_by":0.3},{"if":"track_type == GRADE4 || track_type == GRADE5","multiply_by":0.4}]}'
NONE='{"priority":[]}'

warm 'tokyo-omori-13km' '[[139.767125,35.681236],[139.728,35.588]]' "$COMFORT"
warm 'koshu-kaido' '[[139.6680,35.6750],[139.6150,35.6650]]' "$COMFORT"
warm 'tamagawa' '[[139.6188682,35.6161775],[139.6012463,35.6190760]]' "$NONE"

echo "graphhopper-warmup: done"
