#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

unit="${1:-unknown-unit}"
event="service_failed"
message="systemd unit failed: $unit; inspect local journal logs"
logger -p daemon.err -t learncoding-alert -- "$message"
printf '%s severity=critical event=%s message=%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$event" "$message" >&2

# Some checks run every two minutes. Call the hook at once, then at most once an
# hour while the same unit keeps failing. The journal above has every failure.
repeat_seconds=3600
marker=""
if [[ -n "${RUNTIME_DIRECTORY:-}" ]]; then
  marker="$RUNTIME_DIRECTORY/${unit//[^A-Za-z0-9@._-]/_}"
  age=$(($(date +%s) - $(stat -c %Y -- "$marker" 2>/dev/null || echo 0)))
  if ((age >= 0 && age < repeat_seconds)); then exit 0; fi
fi

backup_env="${ALERT_BACKUP_ENV:-/etc/learncoding/backup.env}"
hook="/etc/learncoding/alert-hook"
if [[ -r "$backup_env" ]]; then
  configured_hook="$(sed -n 's/^ALERT_HOOK=//p' "$backup_env" | tail -n 1)"
  [[ -n "$configured_hook" ]] && hook="$configured_hook"
fi
if [[ -x "$hook" ]]; then
  if ! "$hook" critical "$event" "$message"; then
    logger -p daemon.err -t learncoding-alert -- "alert hook failed"
  elif [[ -n "$marker" ]]; then
    touch -- "$marker"
  fi
fi
