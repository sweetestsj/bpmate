#!/usr/bin/env bash
set -euo pipefail

# Ensure Homebrew, Colima, and Docker binaries are reachable under launchd
# while preserving caller PATH precedence (e.g., custom shims or test stubs).
for _dir in /opt/homebrew/bin /usr/local/bin /usr/bin /bin /usr/sbin /sbin; do
  case ":${PATH:-}:" in
    *":${_dir}:"*) ;;
    *) PATH="${PATH:+${PATH}:}${_dir}" ;;
  esac
done
unset _dir
export PATH

REPO_DIR="${BPMATE_REPO_DIR:-$HOME/projects/bpmate}"
BRANCH="${BPMATE_BRANCH:-main}"
_tmp_base="${TMPDIR:-/tmp}"
_tmp_base="${_tmp_base%/}"
LOCK_DIR="${BPMATE_LOCK_DIR:-${_tmp_base:-/tmp}/bpmate-autodeploy.lock}"
unset _tmp_base

LOCK_HELD=0

log() {
  printf '[%s] %s\n' "$(date -u '+%Y-%m-%dT%H:%M:%SZ')" "$*"
}

cleanup() {
  if [ "$LOCK_HELD" -eq 1 ]; then
    rm -f "${LOCK_DIR}/pid" 2>/dev/null || true
    rmdir "$LOCK_DIR" 2>/dev/null || true
    LOCK_HELD=0
  fi
}

trap cleanup EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

is_pid_alive() {
  local pid="$1"
  if kill -0 "$pid" 2>/dev/null; then
    return 0
  fi
  if command -v ps >/dev/null 2>&1 && ps -p "$pid" >/dev/null 2>&1; then
    return 0
  fi
  return 1
}

acquire_lock() {
  if mkdir "$LOCK_DIR" 2>/dev/null; then
    LOCK_HELD=1
    printf '%s\n' "$$" > "${LOCK_DIR}/pid"
    return 0
  fi

  local pid_file="${LOCK_DIR}/pid"
  if [ ! -f "$pid_file" ]; then
    log "Deploy lock ${LOCK_DIR} is held (initializing); skipping."
    return 1
  fi

  local existing_pid=""
  existing_pid="$(tr -d '[:space:]' < "$pid_file" 2>/dev/null || true)"
  case "$existing_pid" in
    ''|*[!0-9]*)
      log "Deploy lock ${LOCK_DIR} exists with unreadable PID; skipping."
      return 1
      ;;
  esac
  if [ "$existing_pid" -le 0 ]; then
    log "Deploy lock ${LOCK_DIR} exists with invalid PID (${existing_pid}); skipping."
    return 1
  fi

  if is_pid_alive "$existing_pid"; then
    log "Deploy already in progress (pid ${existing_pid}); skipping."
    return 1
  fi

  local confirm_pid=""
  confirm_pid="$(tr -d '[:space:]' < "$pid_file" 2>/dev/null || true)"
  if [ "$confirm_pid" != "$existing_pid" ]; then
    log "Deploy lock ${LOCK_DIR} changed concurrently; skipping."
    return 1
  fi

  log "Recovering stale deploy lock (dead pid ${existing_pid})."
  rm -f "$pid_file" 2>/dev/null || true
  if ! rmdir "$LOCK_DIR" 2>/dev/null; then
    log "Stale lock ${LOCK_DIR} could not be removed (possibly replaced concurrently); skipping."
    return 1
  fi

  if mkdir "$LOCK_DIR" 2>/dev/null; then
    LOCK_HELD=1
    printf '%s\n' "$$" > "${LOCK_DIR}/pid"
    return 0
  fi

  log "Another deploy acquired ${LOCK_DIR} concurrently; skipping."
  return 1
}

if [ ! -d "$REPO_DIR" ] || { [ ! -d "$REPO_DIR/.git" ] && [ ! -f "$REPO_DIR/.git" ]; }; then
  log "Repo directory missing or not a git worktree (${REPO_DIR}); skipping deploy."
  exit 0
fi

if ! command -v docker >/dev/null 2>&1; then
  log "Docker CLI not found in PATH; skipping deploy."
  exit 0
fi

if ! docker info >/dev/null 2>&1; then
  log "Docker daemon is not ready yet (e.g., Colima still starting); skipping deploy."
  exit 0
fi

if ! acquire_lock; then
  exit 0
fi

cd -- "$REPO_DIR"

if ! git fetch origin "$BRANCH" --quiet; then
  log "WARN: git fetch origin ${BRANCH} failed; will retry on next interval."
  exit 0
fi

LOCAL_SHA="$(git rev-parse HEAD)"
if REMOTE_SHA="$(git rev-parse --verify "refs/remotes/origin/${BRANCH}" 2>/dev/null)"; then
  :
elif REMOTE_SHA="$(git rev-parse --verify "FETCH_HEAD" 2>/dev/null)"; then
  :
else
  log "WARN: Could not resolve origin/${BRANCH} after fetch; will retry on next interval."
  exit 0
fi

if [ "$LOCAL_SHA" = "$REMOTE_SHA" ]; then
  exit 0
fi

if git merge-base --is-ancestor "$REMOTE_SHA" "$LOCAL_SHA" 2>/dev/null; then
  exit 0
fi

LOCAL_SHORT="$(git rev-parse --short "$LOCAL_SHA")"
REMOTE_SHORT="$(git rev-parse --short "$REMOTE_SHA")"
log "Update detected on ${BRANCH}: ${LOCAL_SHORT} -> ${REMOTE_SHORT}"

if ! git pull --ff-only origin "$BRANCH"; then
  log "ERROR: git pull --ff-only origin ${BRANCH} failed (local branch may have diverged or working tree is dirty)."
  exit 1
fi

log "Rebuilding and restarting app container via docker compose..."
# compose.yaml binds host port to 127.0.0.1:${BPMATE_PORT:-6270}:8080 (Colima SSH port-forwarding safe).
docker compose up -d --build --force-recreate --wait app

DEPLOYED_SHORT="$(git rev-parse --short HEAD)"
log "Deploy complete: now running ${DEPLOYED_SHORT}"
