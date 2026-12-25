#!/usr/bin/env bash
set -Eeuo pipefail
repo_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)"
checker="$repo_root/infra/ops/check-postgres.sh"
unit="$repo_root/infra/systemd/learncoding-postgres-check.service"
timer="$repo_root/infra/systemd/learncoding-postgres-check.timer"
work="$(mktemp -d)"
trap 'rm -rf -- "$work"' EXIT
fail() { printf 'postgres-check-test-failed: %s\n' "$*" >&2; exit 1; }

cat >"$work/docker" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$*" >"$STUB_ARGS"
exit "$STUB_EXIT"
STUB
chmod 0755 "$work/docker"
export POSTGRES_CHECK_DOCKER="$work/docker" STUB_ARGS="$work/args"

STUB_EXIT=0 bash "$checker" >/dev/null 2>&1 || fail "healthy postgres reported down"
grep -q 'compose -p learncoding ' "$work/args" || fail "checker does not pin compose project"
grep -qx 'Documentation=file:/opt/learncoding/docs/runbooks/logs-and-monitoring.md' "$unit" || fail "Documentation must be a file: URI"
grep -q 'exec -T postgres' "$work/args" || fail "checker does not exec into postgres service"
grep -q 'pg_isready' "$work/args" || fail "checker does not use pg_isready"

if out="$(STUB_EXIT=2 bash "$checker" 2>&1)"; then fail "down postgres reported healthy"; fi
[[ "$out" == *'event=postgres_down'* ]] || fail "missing postgres_down event"

grep -qx 'OnFailure=learncoding-alert@%n.service' "$unit" || fail "service lacks OnFailure alert"
grep -qx 'ExecStart=/usr/bin/bash /opt/learncoding/infra/ops/check-postgres.sh' "$unit" || fail "service ExecStart wrong"
grep -qx 'Unit=learncoding-postgres-check.service' "$timer" || fail "timer unit wrong"
grep -qx 'WantedBy=timers.target' "$timer" || fail "timer not installable"
grep -q 'learncoding-postgres-check.timer' "$repo_root/docs/runbooks/logs-and-monitoring.md" || fail "runbook missing postgres alert"

# The check runs every two minutes, so a long outage must not send an alert each time.
alert_unit="$repo_root/infra/systemd/learncoding-alert@.service"
grep -qx 'RuntimeDirectory=learncoding-alert' "$alert_unit" || fail "alert unit has no place to remember sent alerts"
grep -qx 'RuntimeDirectoryPreserve=yes' "$alert_unit" || fail "alert unit forgets sent alerts when it stops"
cat >"$work/hook" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$3" >>"$HOOK_CALLS"
exit "${HOOK_EXIT:-0}"
STUB
cat >"$work/logger" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$*" >>"$LOGGER_CALLS"
STUB
chmod 0755 "$work/hook" "$work/logger"
printf 'ALERT_HOOK=%s\n' "$work/hook" >"$work/backup.env"
mkdir "$work/run"
export HOOK_CALLS="$work/hook-calls" LOGGER_CALLS="$work/logger-calls" ALERT_BACKUP_ENV="$work/backup.env"
raise() { PATH="$work:$PATH" RUNTIME_DIRECTORY="$work/run" bash "$repo_root/infra/ops/alert.sh" "$1" 2>/dev/null; }
hook_calls() { [[ "$(wc -l <"$HOOK_CALLS")" -eq "$1" ]] || fail "$2"; }

HOOK_EXIT=1 raise learncoding-postgres-check.service
raise learncoding-postgres-check.service
hook_calls 2 "an alert the hook could not send was not tried again"
raise learncoding-postgres-check.service
hook_calls 2 "the same failing unit alerted twice within an hour"
[[ "$(grep -c 'systemd unit failed: learncoding-postgres-check.service' "$LOGGER_CALLS")" -eq 3 ]] || fail "a failure is missing from the journal"
raise learncoding-compose.service
hook_calls 3 "one failing unit hid another"
touch -d '61 minutes ago' "$work/run/learncoding-postgres-check.service"
raise learncoding-postgres-check.service
hook_calls 4 "a unit that still fails after an hour did not alert again"
PATH="$work:$PATH" bash "$repo_root/infra/ops/alert.sh" learncoding-compose.service 2>/dev/null
hook_calls 5 "an older installed unit without the directory lost its alert"
