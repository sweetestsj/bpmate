#!/usr/bin/env bash
set -euo pipefail

# Prepend Homebrew, Colima, and standard system directories for launchd.
# Callers needing custom shim/stub precedence (e.g., tests) may set BPMATE_PREPEND_PATH.
_default_path="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
if [ -n "${PATH:-}" ]; then
  export PATH="${_default_path}:${PATH}"
else
  export PATH="${_default_path}"
fi
if [ -n "${BPMATE_PREPEND_PATH:-}" ]; then
  export PATH="${BPMATE_PREPEND_PATH}:${PATH}"
fi
unset _default_path

log() {
  printf '[%s] %s\n' "$(date -u '+%Y-%m-%dT%H:%M:%SZ')" "$*"
}

if [ -n "${BPMATE_REPO_DIR:-}" ]; then
  REPO_DIR="$BPMATE_REPO_DIR"
elif [ -n "${HOME:-}" ]; then
  REPO_DIR="${HOME}/projects/bpmate"
else
  log "Neither BPMATE_REPO_DIR nor HOME is set; skipping deploy."
  exit 0
fi

BRANCH="${BPMATE_BRANCH:-main}"
# Fixed shared lock path so launchd and interactive macOS shells (which use TMPDIR)
# coordinate on the exact same lock directory.
LOCK_DIR="${BPMATE_LOCK_DIR:-/tmp/bpmate-autodeploy.lock}"
while [ "${#LOCK_DIR}" -gt 1 ] && [ "${LOCK_DIR%/}" != "$LOCK_DIR" ]; do
  LOCK_DIR="${LOCK_DIR%/}"
done
if [ "$LOCK_DIR" = "/" ]; then
  log "ERROR: BPMATE_LOCK_DIR cannot be '/'."
  exit 1
fi
STALE_LOCK_SECONDS="${BPMATE_STALE_LOCK_SECONDS:-120}"
case "$STALE_LOCK_SECONDS" in
  ''|*[!0-9]*) STALE_LOCK_SECONDS=120 ;;
esac
if [ "${#STALE_LOCK_SECONDS}" -gt 9 ] || [ "$STALE_LOCK_SECONDS" -le 0 ]; then
  STALE_LOCK_SECONDS=120
fi

RECOVERY_LOCK="${LOCK_DIR}.recover"
LOCK_HELD=0
LOCK_PID_WRITTEN=0
RECOVERY_HELD=0
RECOVERY_PID_WRITTEN=0

write_pid_atomic() {
  local dir="$1"
  local tmp="${dir}/pid.tmp.$$"
  printf '%s\n' "$$" > "$tmp"
  mv -f "$tmp" "${dir}/pid"
}

release_dir_lock() {
  local dir="$1"
  local pid_written="$2"
  rm -f "${dir}/pid.tmp.$$" 2>/dev/null || true
  if [ "$pid_written" -eq 1 ]; then
    local owner_pid=""
    if [ -f "${dir}/pid" ]; then
      owner_pid="$(LC_ALL=C tr -d '[:space:]' < "${dir}/pid" 2>/dev/null || true)"
    fi
    if [ "$owner_pid" = "$$" ]; then
      rm -f "${dir}/pid" 2>/dev/null || true
      rmdir "$dir" 2>/dev/null || true
    fi
  else
    rmdir "$dir" 2>/dev/null || true
  fi
}

release_recovery_lock() {
  if [ "$RECOVERY_HELD" -eq 1 ]; then
    release_dir_lock "$RECOVERY_LOCK" "$RECOVERY_PID_WRITTEN"
    RECOVERY_HELD=0
    RECOVERY_PID_WRITTEN=0
  fi
}

cleanup() {
  release_recovery_lock
  if [ "$LOCK_HELD" -eq 1 ]; then
    release_dir_lock "$LOCK_DIR" "$LOCK_PID_WRITTEN"
    LOCK_HELD=0
    LOCK_PID_WRITTEN=0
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

get_mtime_epoch() {
  local target="$1"
  local mtime=""
  if mtime="$(stat -c %Y "$target" 2>/dev/null)" && [ -n "$mtime" ]; then
    case "$mtime" in
      ''|*[!0-9]*) ;;
      *) printf '%s' "$mtime"; return 0 ;;
    esac
  fi
  if mtime="$(stat -f %m "$target" 2>/dev/null)" && [ -n "$mtime" ]; then
    case "$mtime" in
      ''|*[!0-9]*) ;;
      *) printf '%s' "$mtime"; return 0 ;;
    esac
  fi
  return 1
}

is_dir_older_than_threshold() {
  local dir="$1"
  local mtime=""
  if ! mtime="$(get_mtime_epoch "$dir")"; then
    return 1
  fi
  local now=""
  now="$(date -u '+%s')"
  case "$now" in
    ''|*[!0-9]*) return 1 ;;
  esac
  if [ "${#mtime}" -gt 12 ] || [ "${#now}" -gt 12 ]; then
    return 1
  fi
  local age=$((now - mtime))
  if [ "$age" -ge "$STALE_LOCK_SECONDS" ]; then
    return 0
  fi
  return 1
}

# Sets global STALE_REASON when the lock directory is confirmed stale; returns 0 if stale, 1 if active.
STALE_REASON=""
check_lock_stale() {
  local dir="$1"
  STALE_REASON=""
  local pid_file="${dir}/pid"

  if [ ! -f "$pid_file" ]; then
    if is_dir_older_than_threshold "$dir"; then
      STALE_REASON="missing pid file past ${STALE_LOCK_SECONDS}s"
      return 0
    fi
    return 1
  fi

  local existing_pid=""
  existing_pid="$(LC_ALL=C tr -d '[:space:]' < "$pid_file" 2>/dev/null || true)"
  case "$existing_pid" in
    ''|*[!0-9]*)
      if is_dir_older_than_threshold "$dir"; then
        STALE_REASON="unreadable pid file past ${STALE_LOCK_SECONDS}s"
        return 0
      fi
      return 1
      ;;
  esac

  local stripped_pid="${existing_pid#"${existing_pid%%[!0]*}"}"
  if [ -z "$stripped_pid" ] || [ "${#stripped_pid}" -gt 10 ]; then
    if is_dir_older_than_threshold "$dir"; then
      STALE_REASON="invalid pid file past ${STALE_LOCK_SECONDS}s"
      return 0
    fi
    return 1
  fi

  if is_pid_alive "$stripped_pid"; then
    return 1
  fi

  STALE_REASON="dead pid ${stripped_pid}"
  return 0
}

remove_stale_dir_atomically() {
  local dir="$1"
  local stale_tmp="${dir}.stale.$$"
  if ! mv "$dir" "$stale_tmp" 2>/dev/null; then
    return 1
  fi
  rm -rf "$stale_tmp"
  return 0
}

acquire_recovery_lock() {
  if mkdir "$RECOVERY_LOCK" 2>/dev/null; then
    RECOVERY_HELD=1
    write_pid_atomic "$RECOVERY_LOCK"
    RECOVERY_PID_WRITTEN=1
    return 0
  fi

  if check_lock_stale "$RECOVERY_LOCK"; then
    if remove_stale_dir_atomically "$RECOVERY_LOCK" && mkdir "$RECOVERY_LOCK" 2>/dev/null; then
      RECOVERY_HELD=1
      write_pid_atomic "$RECOVERY_LOCK"
      RECOVERY_PID_WRITTEN=1
      return 0
    fi
  fi

  return 1
}

acquire_lock() {
  if mkdir "$LOCK_DIR" 2>/dev/null; then
    LOCK_HELD=1
    write_pid_atomic "$LOCK_DIR"
    LOCK_PID_WRITTEN=1
    return 0
  fi

  # Serialize stale-lock inspection and removal behind a recovery lock and move
  # stale directories atomically with mv so concurrent racers cannot delete a live lock.
  if ! acquire_recovery_lock; then
    log "Deploy lock ${LOCK_DIR} recovery already in progress; skipping."
    return 1
  fi

  if [ ! -d "$LOCK_DIR" ]; then
    if mkdir "$LOCK_DIR" 2>/dev/null; then
      LOCK_HELD=1
      write_pid_atomic "$LOCK_DIR"
      LOCK_PID_WRITTEN=1
      release_recovery_lock
      return 0
    fi
    release_recovery_lock
    log "Another deploy acquired ${LOCK_DIR} concurrently; skipping."
    return 1
  fi

  if ! check_lock_stale "$LOCK_DIR"; then
    release_recovery_lock
    log "Deploy already in progress (lock ${LOCK_DIR} is active); skipping."
    return 1
  fi

  log "Recovering stale deploy lock (${STALE_REASON})."
  if ! remove_stale_dir_atomically "$LOCK_DIR"; then
    release_recovery_lock
    log "Stale lock ${LOCK_DIR} could not be removed; skipping."
    return 1
  fi

  if mkdir "$LOCK_DIR" 2>/dev/null; then
    LOCK_HELD=1
    write_pid_atomic "$LOCK_DIR"
    LOCK_PID_WRITTEN=1
    release_recovery_lock
    return 0
  fi

  release_recovery_lock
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

CDPATH='' cd -- "$REPO_DIR"

if ! git fetch origin "$BRANCH" --quiet; then
  log "WARN: git fetch origin ${BRANCH} failed; will retry on next interval."
  exit 0
fi

LOCAL_SHA="$(git rev-parse HEAD)"
# Prefer FETCH_HEAD immediately after git fetch so a stale tracking ref never masks updates.
if REMOTE_SHA="$(git rev-parse --verify "FETCH_HEAD" 2>/dev/null)"; then
  :
elif REMOTE_SHA="$(git rev-parse --verify "refs/remotes/origin/${BRANCH}" 2>/dev/null)"; then
  :
else
  log "WARN: Could not resolve FETCH_HEAD or origin/${BRANCH} after fetch; will retry on next interval."
  exit 0
fi

GIT_DIR_PATH="$(git rev-parse --git-dir)"
PENDING_MARKER="${GIT_DIR_PATH}/bpmate-deploy-pending"

HAS_PENDING=0
if [ -f "$PENDING_MARKER" ]; then
  HAS_PENDING=1
fi

NEEDS_PULL=0
if [ "$LOCAL_SHA" != "$REMOTE_SHA" ] && ! git merge-base --is-ancestor "$REMOTE_SHA" "$LOCAL_SHA" 2>/dev/null; then
  NEEDS_PULL=1
fi

if [ "$NEEDS_PULL" -eq 0 ] && [ "$HAS_PENDING" -eq 0 ]; then
  exit 0
fi

LOCAL_SHORT="$(git rev-parse --short "$LOCAL_SHA")"
REMOTE_SHORT="$(git rev-parse --short "$REMOTE_SHA")"

if [ "$NEEDS_PULL" -eq 1 ]; then
  printf '%s\n' "$REMOTE_SHA" > "$PENDING_MARKER"
  log "Update detected on ${BRANCH}: ${LOCAL_SHORT} -> ${REMOTE_SHORT}"
  if ! git pull --ff-only origin "$BRANCH"; then
    if [ "$(git rev-parse HEAD)" = "$LOCAL_SHA" ]; then
      rm -f "$PENDING_MARKER"
    fi
    log "ERROR: git pull --ff-only origin ${BRANCH} failed (local branch may have diverged or working tree is dirty)."
    exit 1
  fi
else
  log "Retrying pending deploy for ${LOCAL_SHORT}..."
fi

log "Rebuilding and restarting app container via docker compose..."
# compose.yaml binds host port to 127.0.0.1:${BPMATE_PORT:-6270}:8080 (Colima SSH port-forwarding safe).
docker compose up -d --build --force-recreate --wait app

rm -f "$PENDING_MARKER"
DEPLOYED_SHORT="$(git rev-parse --short HEAD)"
log "Deploy complete: now running ${DEPLOYED_SHORT}"
