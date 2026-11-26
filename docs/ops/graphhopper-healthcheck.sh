#!/usr/bin/env bash
# One-minute health probe for the private GraphHopper instance.
#
# Exits non-zero when /health stops answering; the systemd unit's OnFailure
# mails the owner (docs/ops/graphhopper.md §9). No monitoring SaaS is involved.
# The Worker answers 503 + Retry-After: 15 while this fails, and the app keeps
# the loaded route (§6.3), so this probe decides when a human looks, not when
# navigation stops.
set -euo pipefail

HEALTH_URL="${GH_HEALTH_URL:-http://127.0.0.1:8990/health}"
TIMEOUT_SECONDS="${GH_HEALTH_TIMEOUT_SECONDS:-5}"

if curl -fsS --max-time "$TIMEOUT_SECONDS" -o /dev/null "$HEALTH_URL"; then
  exit 0
fi

echo "graphhopper-healthcheck: $HEALTH_URL did not answer within ${TIMEOUT_SECONDS}s" >&2
# Enough context for the mail body without re-running the probe by hand.
{
  systemctl --no-pager --lines=20 status graphhopper.service 2>&1 || true
  echo '---'
  journalctl -u graphhopper --no-pager --lines=20 2>&1 || true
} >&2
exit 1
