#!/usr/bin/env bash
# Install/uninstall the Atlas worker (and optionally the web app) as macOS launch agents for the current user.
# Usage: scripts/launchd.sh install|uninstall|status
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
AGENTS="$HOME/Library/LaunchAgents"
LOGS="$HOME/Library/Logs/Atlas"
PNPM="$(command -v pnpm || true)"
labels=(com.atlas.worker com.atlas.web)
cmds=("worker:start" "start")

plist() { # label script
  local extra=""
  if [[ "$2" == "start" ]]; then extra="<string>--hostname</string><string>127.0.0.1</string>"; fi
  cat <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$1</string>
  <key>ProgramArguments</key><array><string>$PNPM</string><string>$2</string>$extra</array>
  <key>WorkingDirectory</key><string>$ROOT</string>
  <key>EnvironmentVariables</key><dict><key>PATH</key><string>$(dirname "$PNPM"):/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin</string></dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>15</integer>
  <key>StandardOutPath</key><string>$LOGS/$1.log</string>
  <key>StandardErrorPath</key><string>$LOGS/$1.log</string>
</dict></plist>
PLIST
}

case "${1:-}" in
  install)
    [[ "$(uname)" == "Darwin" ]] || { echo "launchd is macOS-only"; exit 1; }
    [[ -n "$PNPM" ]] || { echo "pnpm not found on PATH"; exit 1; }
    mkdir -p "$AGENTS" "$LOGS"
    (cd "$ROOT" && pnpm build)
    for i in 0 1; do
      f="$AGENTS/${labels[$i]}.plist"
      plist "${labels[$i]}" "${cmds[$i]}" > "$f"
      launchctl bootout "gui/$(id -u)/${labels[$i]}" 2>/dev/null || true
      launchctl bootstrap "gui/$(id -u)" "$f"
      echo "✓ ${labels[$i]} installed (logs: $LOGS/${labels[$i]}.log)"
    done
    echo "Open http://localhost:3000";;
  uninstall)
    for l in "${labels[@]}"; do launchctl bootout "gui/$(id -u)/$l" 2>/dev/null || true; rm -f "$AGENTS/$l.plist"; echo "✓ $l removed"; done;;
  status)
    for l in "${labels[@]}"; do launchctl print "gui/$(id -u)/$l" 2>/dev/null | grep -E "state|pid" | head -2 || echo "$l: not installed"; done;;
  *) echo "Usage: $0 install|uninstall|status"; exit 1;;
esac
