#!/usr/bin/env bash
set -euo pipefail

LABEL="com.bpmate.autodeploy"
LAUNCHD_PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"

strip_trailing_slash() {
  local p="$1"
  while [ "${#p}" -gt 1 ] && [ "${p%/}" != "$p" ]; do
    p="${p%/}"
  done
  printf '%s' "$p"
}

xml_escape() {
  printf '%s' "$1" | sed \
    -e 's/&/\&amp;/g' \
    -e 's/</\&lt;/g' \
    -e 's/>/\&gt;/g' \
    -e 's/"/\&quot;/g' \
    -e "s/'/\&apos;/g"
}

usage() {
  cat <<'EOF'
Usage: bash scripts/install-mac-autodeploy.sh [--uninstall | -h | --help]

Installs (or updates) the macOS LaunchAgent com.bpmate.autodeploy to run
scripts/mac-auto-deploy.sh at login and every 60 seconds.

Options:
  --uninstall    Boot out and remove ~/Library/LaunchAgents/com.bpmate.autodeploy.plist
  -h, --help     Show this help text

Environment overrides:
  BPMATE_REPO_DIR           Repository path (default: $HOME/projects/bpmate)
  BPMATE_LAUNCHAGENTS_DIR   LaunchAgents directory (default: $HOME/Library/LaunchAgents)
  BPMATE_LOGS_DIR           Logs directory (default: $HOME/Library/Logs)
  BPMATE_LAUNCHCTL_BIN      launchctl binary (default: launchctl)
EOF
}

UNINSTALL=0
while [ "$#" -gt 0 ]; do
  case "$1" in
    --uninstall)
      UNINSTALL=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Error: unknown argument '$1'" >&2
      usage >&2
      exit 1
      ;;
  esac
done

REPO_DIR="$(strip_trailing_slash "${BPMATE_REPO_DIR:-$HOME/projects/bpmate}")"
LAUNCH_AGENTS_DIR="$(strip_trailing_slash "${BPMATE_LAUNCHAGENTS_DIR:-$HOME/Library/LaunchAgents}")"
LOGS_DIR="$(strip_trailing_slash "${BPMATE_LOGS_DIR:-$HOME/Library/Logs}")"
LAUNCHCTL_BIN="${BPMATE_LAUNCHCTL_BIN:-launchctl}"

PLIST_PATH="${LAUNCH_AGENTS_DIR%/}/${LABEL}.plist"
LOG_PATH="${LOGS_DIR%/}/bpmate-autodeploy.log"
UID_NUM="$(id -u)"
DOMAIN_TARGET="gui/${UID_NUM}"

if [ "$UNINSTALL" -eq 1 ]; then
  "$LAUNCHCTL_BIN" bootout "$DOMAIN_TARGET" "$PLIST_PATH" 2>/dev/null || true
  rm -f "$PLIST_PATH"
  echo "Uninstalled ${LABEL} (removed ${PLIST_PATH})."
  exit 0
fi

if [ ! -d "$REPO_DIR" ]; then
  echo "Error: repository directory not found at ${REPO_DIR}" >&2
  exit 1
fi
REPO_DIR="$(CDPATH='' cd -- "$REPO_DIR" && pwd)"
DEPLOY_SCRIPT="${REPO_DIR%/}/scripts/mac-auto-deploy.sh"

if [ ! -f "$DEPLOY_SCRIPT" ]; then
  echo "Error: deploy script not found at ${DEPLOY_SCRIPT}" >&2
  exit 1
fi
chmod +x "$DEPLOY_SCRIPT"

mkdir -p "$LAUNCH_AGENTS_DIR" "$LOGS_DIR"

TMP_PLIST=""
BACKUP_PLIST=""
cleanup() {
  if [ -n "$TMP_PLIST" ]; then
    rm -f "$TMP_PLIST" 2>/dev/null || true
  fi
  if [ -n "$BACKUP_PLIST" ]; then
    rm -f "$BACKUP_PLIST" 2>/dev/null || true
  fi
}
trap cleanup EXIT

ESC_LABEL="$(xml_escape "$LABEL")"
ESC_DEPLOY_SCRIPT="$(xml_escape "$DEPLOY_SCRIPT")"
ESC_REPO_DIR="$(xml_escape "$REPO_DIR")"
ESC_LOG_PATH="$(xml_escape "$LOG_PATH")"
ESC_LAUNCHD_PATH="$(xml_escape "$LAUNCHD_PATH")"
ESC_HOME="$(xml_escape "$HOME")"

TMP_PLIST="$(mktemp "${LAUNCH_AGENTS_DIR%/}/${LABEL}.plist.XXXXXX")"
cat > "$TMP_PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${ESC_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/bash</string>
    <string>${ESC_DEPLOY_SCRIPT}</string>
  </array>
  <key>WorkingDirectory</key>
  <string>${ESC_REPO_DIR}</string>
  <key>RunAtLoad</key>
  <true/>
  <key>StartInterval</key>
  <integer>60</integer>
  <key>StandardOutPath</key>
  <string>${ESC_LOG_PATH}</string>
  <key>StandardErrorPath</key>
  <string>${ESC_LOG_PATH}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>${ESC_LAUNCHD_PATH}</string>
    <key>HOME</key>
    <string>${ESC_HOME}</string>
    <key>BPMATE_REPO_DIR</key>
    <string>${ESC_REPO_DIR}</string>
  </dict>
</dict>
</plist>
EOF
chmod 644 "$TMP_PLIST"

if [ -f "$PLIST_PATH" ]; then
  BACKUP_PLIST="$(mktemp "${LAUNCH_AGENTS_DIR%/}/${LABEL}.plist.bak.XXXXXX")"
  cp -p "$PLIST_PATH" "$BACKUP_PLIST"
fi

mv -f "$TMP_PLIST" "$PLIST_PATH"
TMP_PLIST=""

"$LAUNCHCTL_BIN" bootout "$DOMAIN_TARGET" "$PLIST_PATH" 2>/dev/null || true
if ! "$LAUNCHCTL_BIN" bootstrap "$DOMAIN_TARGET" "$PLIST_PATH"; then
  if [ -n "$BACKUP_PLIST" ] && [ -f "$BACKUP_PLIST" ]; then
    mv -f "$BACKUP_PLIST" "$PLIST_PATH"
    BACKUP_PLIST=""
    "$LAUNCHCTL_BIN" bootstrap "$DOMAIN_TARGET" "$PLIST_PATH" 2>/dev/null || true
  else
    rm -f "$PLIST_PATH"
  fi
  echo "Error: launchctl bootstrap failed for ${PLIST_PATH}" >&2
  exit 1
fi
if [ -n "$BACKUP_PLIST" ]; then
  rm -f "$BACKUP_PLIST"
  BACKUP_PLIST=""
fi

echo "Installed ${LABEL}:"
echo "  Plist:     ${PLIST_PATH}"
echo "  Repo:      ${REPO_DIR}"
echo "  Schedule:  RunAtLoad + every 60s"
echo "  Logs:      ${LOG_PATH}"
echo "  Uninstall: bash ${REPO_DIR%/}/scripts/install-mac-autodeploy.sh --uninstall"
