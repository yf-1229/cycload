#!/usr/bin/env bash
# Weekly kanto OSM refresh.
#
# Import the new graph beside the running one, verify it on scratch ports, then
# swap a symlink and restart. Measured on the spike host: import 83 s, peak RSS
# 5.10 GiB, graph 328 MB, restart ~2 s (spike §2/§9). The live graph is never
# touched while importing, so the restart is the only downtime.
#
# Run as root (the systemd unit does): the import and the verification server
# drop to user gh with runuser, and the restart needs root anyway.
set -euo pipefail

BASE="${GH_BASE:-/opt/graphhopper}"
JAR="$BASE/graphhopper-web-11.1.jar"
CONFIG="${GH_CONFIG:-/etc/graphhopper/config.yml}"
GRAPH_DIR="$BASE/graph"
CURRENT="$GRAPH_DIR/graph-current"
PBF_DIR="$BASE/pbf"
PBF="$PBF_DIR/kanto-latest.osm.pbf"
PBF_URL="https://download.geofabrik.de/asia/japan/kanto-latest.osm.pbf"
VERIFY_APP_PORT=18989
VERIFY_ADMIN_PORT=18990
HEALTH_URL="http://127.0.0.1:8990/health"
KEEP=2
JVM_OPTS=(-Xmx10g -XX:MaxMetaspaceSize=512m)

log() { printf 'graphhopper-update: %s\n' "$*"; }

# One import at a time; a second timer overlap would double the peak RSS.
exec 9>/run/lock/graphhopper-update.lock
flock -n 9 || { log "another update is running"; exit 1; }

# Old graph + new graph + PBF is ~1.5 GB; stop before filling the disk.
avail_kb=$(df --output=avail "$BASE" | tail -n 1)
if (( avail_kb < 4000000 )); then
  log "not enough disk: ${avail_kb} KB free, need ~4000000 KB"
  exit 1
fi

stamp=$(date -u +%Y%m%d-%H%M%S)
new_graph="$GRAPH_DIR/graph-kanto-$stamp"

live_config=$(mktemp)
verify_config=$(mktemp)
verify_pid=""
cleanup() {
  if [[ -n "$verify_pid" ]]; then
    kill "$verify_pid" 2>/dev/null || true
    wait "$verify_pid" 2>/dev/null || true
  fi
  rm -f "$live_config" "$verify_config"
}
trap cleanup EXIT

# 1. Fetch and checksum the extract before anything touches the live graph.
log "downloading $PBF_URL"
curl -fsSL --retry 3 -o "$PBF.tmp" "$PBF_URL"
expected=$(curl -fsSL --retry 3 "$PBF_URL.md5" | awk '{print $1}')
if [[ -z "$expected" ]]; then
  log "no checksum published; refusing to swap an unverified extract"
  exit 1
fi
printf '%s  %s\n' "$expected" "$PBF.tmp" | md5sum -c -
mv "$PBF.tmp" "$PBF"
chown gh:gh "$PBF"

# 2. Import beside the running graph. graph.location and datareader.file are the
# only lines that differ from the deployed config.
log "importing into $new_graph"
install -d -o gh -g gh "$new_graph"
sed -e "s|^  datareader.file:.*|  datareader.file: $PBF|" \
    -e "s|^  graph.location:.*|  graph.location: $new_graph|" \
    "$CONFIG" > "$live_config"
runuser -u gh -- java "${JVM_OPTS[@]}" -jar "$JAR" import "$live_config"

# 3. Verify on scratch ports before the swap: /health plus one known route.
log "verifying on ports $VERIFY_APP_PORT/$VERIFY_ADMIN_PORT"
sed -e "s|^      port: 8989.*|      port: $VERIFY_APP_PORT|" \
    -e "s|^      port: 8990.*|      port: $VERIFY_ADMIN_PORT|" \
    "$live_config" > "$verify_config"
runuser -u gh -- java "${JVM_OPTS[@]}" -jar "$JAR" server "$verify_config" &
verify_pid=$!

verify_deadline=$(( SECONDS + 180 ))
until curl -fsS --max-time 2 -o /dev/null "http://127.0.0.1:$VERIFY_ADMIN_PORT/health"; do
  if ! kill -0 "$verify_pid" 2>/dev/null; then
    log "verification server exited during startup"
    exit 1
  fi
  if (( SECONDS >= verify_deadline )); then
    log "verification server not healthy after 180s"
    exit 1
  fi
  sleep 2
done

body=$(curl -sS --max-time 60 -H 'Content-Type: application/json' -X POST \
  "http://127.0.0.1:$VERIFY_APP_PORT/route" \
  --data '{"points":[[139.767125,35.681236],[139.728,35.588]],"profile":"bike","ch.disable":true,"points_encoded":false}' || true)
if ! grep -qE '"distance"[[:space:]]*:[[:space:]]*[0-9]+' <<<"$body"; then
  log "verification route returned no distance; keeping the live graph"
  exit 1
fi
kill "$verify_pid"
wait "$verify_pid" 2>/dev/null || true
verify_pid=""

# 4. Atomic symlink swap, then restart. The restart is the ~2 s of downtime.
previous=$(readlink -f "$CURRENT" 2>/dev/null || true)
log "swapping graph-current -> $new_graph"
ln -sfn "$new_graph" "$CURRENT.tmp"
mv -T "$CURRENT.tmp" "$CURRENT"
systemctl restart graphhopper

restart_deadline=$(( SECONDS + 180 ))
until curl -fsS --max-time 2 -o /dev/null "$HEALTH_URL"; do
  if (( SECONDS >= restart_deadline )); then
    log "restarted server not healthy after 180s; rolling back"
    if [[ -n "$previous" ]]; then
      ln -sfn "$previous" "$CURRENT.tmp"
      mv -T "$CURRENT.tmp" "$CURRENT"
      systemctl restart graphhopper || true
      log "rolled back to $previous"
    fi
    exit 1
  fi
  sleep 2
done

# 5. Keep KEEP generations, never the live one.
mapfile -t graphs < <(find "$GRAPH_DIR" -maxdepth 1 -type d -name 'graph-kanto-*' -printf '%f\n' | sort)
if (( ${#graphs[@]} > KEEP )); then
  drop=$(( ${#graphs[@]} - KEEP ))
  live=$(readlink -f "$CURRENT")
  for name in "${graphs[@]:0:drop}"; do
    if [[ "$GRAPH_DIR/$name" != "$live" ]]; then
      log "removing old graph $name"
      rm -rf -- "${GRAPH_DIR:?}/$name"
    fi
  done
fi

log "done; live graph is $new_graph"
