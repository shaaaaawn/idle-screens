#!/bin/bash
# Repeatable client perf pass: iPhone load/scroll, tvOS playback, Mac probe.
# Writes one JSON file. Simulator frame times are the Mac's — compare two
# runs on one machine, never with a phone.
#
#   apps/ios/scripts/perf-clients.sh [out.json]
#
# Needs Debug builds. Rebuilds if the .app is missing.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
IOS="$ROOT/apps/ios"
MAC="$ROOT/apps/mac"
OUT="${1:-/tmp/idle-screens-perf.json}"
WORK="${PERF_WORK:-/tmp/idle-screens-perf}"
DD_IOS="${DD_IOS:-/tmp/dd-ios}"
DD_TVOS="${DD_TVOS:-/tmp/dd-tvos}"
BUNDLE=com.hermosalabs.idlescreens
mkdir -p "$WORK" "$(dirname "$OUT")"

need() { command -v "$1" >/dev/null || { echo "missing $1" >&2; exit 1; }; }
need xcrun; need xcodebuild; need python3

device_udid() {
  local pattern="$1"
  xcrun simctl list devices available | grep -m1 "$pattern" | grep -oE '[0-9A-F-]{36}'
}

boot() {
  local udid="$1"
  xcrun simctl boot "$udid" >/dev/null 2>&1 || true
  xcrun simctl bootstatus "$udid" -b
}

newer_than() {
  local product="$1"
  [[ ! -e "$product" ]] && return 0
  find "$IOS/IdleScreens" "$IOS/IdleScreensTV" "$IOS/project.yml" -newer "$product" | grep -q .
}

build_ios() {
  local dest="platform=iOS Simulator,id=$1"
  local app="$DD_IOS/Build/Products/Debug-iphonesimulator/IdleScreens.app"
  if newer_than "$app"; then
    echo "==> Building iPhone Debug"
    (cd "$IOS" && xcodegen generate >/dev/null)
    xcodebuild -project "$IOS/IdleScreens.xcodeproj" -scheme IdleScreens \
      -destination "$dest" -derivedDataPath "$DD_IOS" -configuration Debug \
      build >/tmp/idle-screens-perf-ios-build.log
  fi
}

build_tvos() {
  local dest="platform=tvOS Simulator,id=$1"
  local app="$DD_TVOS/Build/Products/Debug-appletvsimulator/IdleScreensTV.app"
  if newer_than "$app"; then
    echo "==> Building tvOS Debug"
    (cd "$IOS" && xcodegen generate >/dev/null)
    xcodebuild -project "$IOS/IdleScreens.xcodeproj" -scheme IdleScreensTV \
      -destination "$dest" -derivedDataPath "$DD_TVOS" -configuration Debug \
      build >/tmp/idle-screens-perf-tvos-build.log
  fi
}

# Launch with a pty so print() lines land in the log, wait for a marker, stop.
capture() {
  local udid="$1" log="$2" marker="$3" timeout="$4"
  shift 4
  : >"$log"
  xcrun simctl terminate "$udid" "$BUNDLE" >/dev/null 2>&1 || true
  sleep 1
  xcrun simctl launch --console-pty "$udid" "$BUNDLE" "$@" >"$log" 2>&1 &
  local pid=$!
  local waited=0
  while (( waited < timeout )); do
    if grep -Fq "$marker" "$log"; then
      break
    fi
    if ! kill -0 "$pid" 2>/dev/null; then
      break
    fi
    sleep 1
    waited=$((waited + 1))
  done
  xcrun simctl terminate "$udid" "$BUNDLE" >/dev/null 2>&1 || true
  wait "$pid" 2>/dev/null || true
  if ! grep -Fq "$marker" "$log"; then
    echo "timed out waiting for $marker in $log" >&2
    tail -40 "$log" >&2 || true
    return 1
  fi
}

IPHONE="$(device_udid 'iPhone')"
TV="$(device_udid 'Apple TV')"
[[ -n "$IPHONE" ]] || { echo "no iPhone simulator" >&2; exit 1; }
[[ -n "$TV" ]] || { echo "no Apple TV simulator" >&2; exit 1; }

echo "==> Booting simulators"
boot "$IPHONE"
boot "$TV"

build_ios "$IPHONE"
build_tvos "$TV"

echo "==> Installing"
xcrun simctl install "$IPHONE" "$DD_IOS/Build/Products/Debug-iphonesimulator/IdleScreens.app"
xcrun simctl install "$TV" "$DD_TVOS/Build/Products/Debug-appletvsimulator/IdleScreensTV.app"

echo "==> iPhone lobby load"
capture "$IPHONE" "$WORK/iphone-load.log" "page loaded" 40 -channel lobby

echo "==> iPhone playback meter"
capture "$IPHONE" "$WORK/iphone-perf.log" "[perf-done]" 35 -channel lobby -perf-meter -perf-seconds 8

echo "==> iPhone feed scroll"
capture "$IPHONE" "$WORK/iphone-scroll.log" "[scroll-feed] done" 55 -channel lobby -scroll-meter -scroll-feed -scroll-hops 3

echo "==> tvOS lobby playback meter"
capture "$TV" "$WORK/tvos-perf.log" "[perf-done]" 35 -channel lobby -perf-meter -perf-seconds 8

echo "==> Mac probe + footprint"
if [[ ! -x "$MAC/dist/IdleScreens.app/Contents/MacOS/IdleScreens" ]]; then
  (cd "$MAC" && ./scripts/build-app.sh)
fi
MAC_BIN="$MAC/dist/IdleScreens.app/Contents/MacOS/IdleScreens"
"$MAC_BIN" --probe >"$WORK/macos-probe.txt" 2>&1 || true
"$MAC_BIN" --show --hold >"$WORK/macos-hold.log" 2>&1 &
MAC_PID=$!
sleep 4
if kill -0 "$MAC_PID" 2>/dev/null; then
  footprint "$MAC_PID" >"$WORK/macos-footprint.txt" 2>&1 || true
  kill "$MAC_PID" 2>/dev/null || true
  wait "$MAC_PID" 2>/dev/null || true
else
  echo "Mac --show --hold exited early" >&2
  cat "$WORK/macos-hold.log" >&2 || true
fi

python3 - "$OUT" "$WORK" "$IPHONE" "$TV" <<'PY'
import json, os, re, sys, time
out, work, iphone, tv = sys.argv[1:5]

def read(name):
    path = os.path.join(work, name)
    try:
        with open(path, encoding="utf-8", errors="replace") as f:
            return f.read()
    except FileNotFoundError:
        return ""

def swipe_marks(text):
    marks = []
    for line in text.splitlines():
        m = re.search(r"\[swipe\] \+(\d+)ms (.+)$", line)
        if m:
            marks.append({"ms": int(m.group(1)), "label": m.group(2)})
    return marks

def perf_line(text):
    for line in text.splitlines():
        if line.startswith("[perf] "):
            fields = {}
            for part in line[len("[perf] "):].split():
                if "=" not in part:
                    continue
                k, v = part.split("=", 1)
                if v.endswith("ms"):
                    fields[k] = int(v[:-2])
                else:
                    try:
                        fields[k] = int(v)
                    except ValueError:
                        try:
                            fields[k] = float(v)
                        except ValueError:
                            fields[k] = v
            return {"line": line, "fields": fields}
    return None

def scroll_lines(text):
    rows = []
    for line in text.splitlines():
        if line.startswith("[scroll] "):
            fields = {}
            for part in line[len("[scroll] "):].split():
                if "=" not in part:
                    continue
                k, v = part.split("=", 1)
                if v.endswith("ms"):
                    fields[k] = int(v[:-2])
                else:
                    try:
                        fields[k] = int(v)
                    except ValueError:
                        fields[k] = v
            rows.append({"line": line, "fields": fields})
    return rows

probe = read("macos-probe.txt")
foot = read("macos-footprint.txt")
phys = None
m = re.search(r"phys_footprint:\s+([0-9.]+)\s*([KMG]?B)", foot)
if m:
    phys = m.group(0)

payload = {
    "capturedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
    "note": "Simulator frame times are the Mac's. Compare two runs on one machine.",
    "devices": {"iphone": iphone, "tvos": tv},
    "iphone": {
        "lobbyLoad": {"marks": swipe_marks(read("iphone-load.log"))},
        "playback": perf_line(read("iphone-perf.log")),
        "scroll": scroll_lines(read("iphone-scroll.log")),
    },
    "tvos": {
        "playback": perf_line(read("tvos-perf.log")),
    },
    "macos": {
        "probe": probe.strip().splitlines()[-1] if probe.strip() else None,
        "physFootprint": phys,
    },
}
with open(out, "w", encoding="utf-8") as f:
    json.dump(payload, f, indent=2)
    f.write("\n")
print(out)
PY

echo "==> Wrote $OUT"
