#!/bin/sh
# Usage: sh spikes/seatbelt-sandbox/run.sh
# Runs each probe under sandbox-exec first, then once without a sandbox as the control.
# It writes only in a new folder under the system temp folder and deletes nothing.
set -eu

here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/../.." && pwd)
node=$(realpath "$(command -v node)")
electron=$(cd "$repo/apps/desktop" && node -p "require('electron')" | tail -n 1)
electron_app=${electron%/Contents/MacOS/Electron}

work=$(realpath "$(mktemp -d)")
mkdir "$work/code" "$work/data" "$work/outside"
cp "$here/probe.mjs" "$here/echo.mjs" "$work/code/"
cd "$work/code"

own=47911
other=47912
node -e "require('node:http').createServer((q, r) => r.end('other')).listen($other, '127.0.0.1'); setTimeout(() => process.exit(0), 30000)" &
listener=$!
sleep 1

probe() { PROBE_SECRET=secret "$@" probe.mjs "$own" "$other" "$work/data" "$work/outside" "$repo/package.json"; }
sandbox() { profile=$1; runtime=$2; shift 2; sandbox-exec -f "$here/$profile" -D RUNTIME="$runtime" -D CODE="$work/code" -D DATA="$work/data" -D LISTEN="localhost:$own" "$@"; }

sw_vers
echo "node $("$node" --version), electron $(ELECTRON_RUN_AS_NODE=1 "$electron" -p 'process.versions.electron + " with node " + process.versions.node')"

echo "== 1. Node under listen.sb"
probe sandbox listen.sb "$node" "$node"
echo "== 2. Electron as Node under listen.sb"
ELECTRON_RUN_AS_NODE=1 probe sandbox listen.sb "$electron_app" "$electron"
echo "== 3. Files that the sandboxed runs left (expected: data/ok.txt only)"
find "$work" -name '*.txt'
echo "== 4. A process outside the sandbox calls the sandboxed listener"
STAY=1 probe sandbox listen.sb "$node" "$node" > /dev/null &
sleep 2
curl -s -m 2 "http://127.0.0.1:$own/" && echo " (curl exit 0)"
wait $!
echo "== 5. Electron as Node under stdio.sb: stdin and stdout work, listen does not"
echo ping | ELECTRON_RUN_AS_NODE=1 sandbox stdio.sb "$electron_app" "$electron" echo.mjs
echo "== 6. Node from a working folder that the profile does not allow"
(cd "$work" && sandbox listen.sb "$node" "$node" -p 'process.cwd()' 2>&1 | grep -m1 EPERM) || echo "no error"
echo "== 7. Control: Node without a sandbox"
probe "$node"

kill "$listener" 2> /dev/null || true
echo "work folder: $work"
