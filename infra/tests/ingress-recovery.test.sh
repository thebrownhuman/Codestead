#!/usr/bin/bash
# shellcheck disable=SC2016  # Mutation snippets are intentionally expanded by eval later.
set -Eeuo pipefail
umask 077
readonly PATH=/usr/sbin:/usr/bin:/sbin:/bin
export PATH

fail() { printf 'FAIL: %s\n' "$*" >&2; exit 1; }
[[ "$(uname -s)" == Linux && "$EUID" == 0 ]] || fail 'ingress recovery tests require Linux root'
repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd -P)"
subject="$repo_root/infra/ops/recover-production-ingress.sh"
service="$repo_root/infra/systemd/learncoding-ingress-recovery.service"
[[ -f "$subject" && -f "$service" ]] || fail 'ingress recovery artifacts are missing'

work="$(mktemp -d /root/codestead-ingress-recovery.XXXXXX)"
lock_holder_pid=
cleanup() {
  if [[ -n "$lock_holder_pid" ]]; then
    kill "$lock_holder_pid" 2>/dev/null || true
    wait "$lock_holder_pid" 2>/dev/null || true
  fi
  [[ "$work" == /root/codestead-ingress-recovery.* ]] && rm -rf -- "$work"
}
trap cleanup EXIT HUP INT TERM
chmod 0700 "$work"
mkdir -m 0700 "$work/bin" "$work/repo" "$work/repo/infra" "$work/repo/infra/ops" "$work/config" "$work/run"
touch "$work/repo/compose.yaml" "$work/config/compose.env" "$work/trace"
: >"$work/run/codestead-release.lock"
chmod 0600 "$work/run/codestead-release.lock"
printf '0\n' >"$work/discovery-count"
printf '0\n' >"$work/stop-count"
chmod 0644 "$work/repo/compose.yaml" "$work/config/compose.env"
cp "$repo_root/infra/ops/ingress-control.py" "$work/repo/infra/ops/ingress-control.py"
chmod 0644 "$work/repo/infra/ops/ingress-control.py"

cat >"$work/bin/date" <<'EOF'
#!/usr/bin/bash
[[ "$*" == +%s ]] || exit 64
if [[ "${FAKE_RECOVERY_SCENARIO:-}" == lock-path-swap && ! -e "$FAKE_ROOT/lock-swap.done" ]]; then
  : >"$FAKE_ROOT/lock-swap.done"
  mv -- "$FAKE_ROOT/run/codestead-release.lock" "$FAKE_ROOT/run/codestead-release.lock.detached"
  : >"$FAKE_ROOT/run/codestead-release.lock"
  chmod 0600 "$FAKE_ROOT/run/codestead-release.lock"
fi
if [[ "${FAKE_NEXT_NOW:-$FAKE_NOW}" == "$FAKE_NOW" ]]; then
  printf '%s\n' "$FAKE_NOW"
  exit 0
fi
date_count="$(<"$FAKE_ROOT/date-count")"
if (( date_count == 0 )); then
  printf '%s\n' "$FAKE_NOW"
else
  printf '%s\n' "$FAKE_NEXT_NOW"
fi
printf '%s\n' "$((date_count + 1))" >"$FAKE_ROOT/date-count"
EOF
cat >"$work/bin/python3.12" <<'EOF'
#!/usr/bin/bash
printf 'control:%s\n' "${4:-missing}" >>"$FAKE_TRACE"
[[ "${5:-}" != --now ]] || printf 'control-now:%s:%s\n' "${4:-missing}" "${6:-missing}" >>"$FAKE_TRACE"
exec /usr/bin/python3.12 "$@"
EOF
cat >"$work/bin/timeout" <<'EOF'
#!/usr/bin/bash
if [[ "${FAKE_TIMEOUT_TRACE:-false}" == true ]]; then
  deadline=missing
  kill_after=0
  for argument in "$@"; do
    case "$argument" in
      --kill-after=*) kill_after="${argument#--kill-after=}"; kill_after="${kill_after%s}" ;;
      [0-9]*s) deadline="${argument%s}"; break ;;
    esac
  done
  [[ "$deadline" =~ ^[0-9]+$ && "$kill_after" =~ ^[0-9]+$ ]] || exit 97
  printf 'timeout:%s:kill-after:%s\n' "$deadline" "$kill_after" >>"$FAKE_TRACE"
fi
exec /usr/bin/timeout "$@"
EOF
cat >"$work/bin/docker" <<'EOF'
#!/usr/bin/bash
set -Eeuo pipefail
[[ "${DOCKER_HOST:-}" == unix:///var/run/docker.sock ]] || exit 96
[[ "${COMPOSE_PROFILES+x}" == x && "$COMPOSE_PROFILES" == "${FAKE_EXPECTED_PROFILES-}" ]] || exit 96
for ambient_name in DOCKER_CONTEXT DOCKER_TLS DOCKER_TLS_VERIFY DOCKER_CERT_PATH DOCKER_CONFIG \
  DOCKER_API_VERSION BUILDKIT_HOST COMPOSE_FILE COMPOSE_ENV_FILES COMPOSE_PATH_SEPARATOR COMPOSE_PROJECT_NAME; do
  [[ -z "${!ambient_name-}" ]] || exit 96
done
if [[ "$*" == info ]]; then
  printf '%s\n' docker:info >>"$FAKE_TRACE"
  [[ "${FAKE_DOCKER_AVAILABLE:-true}" == true ]]
  exit
fi
if [[ "$1" == ps ]]; then
  [[ "$*" == "ps --filter label=com.docker.compose.project=learncoding --filter label=com.docker.compose.service=cloudflared --format {{.ID}}" ]] || exit 64
  printf '%s\n' docker:discover:tunnel >>"$FAKE_TRACE"
  if [[ "${FAKE_NO_COUNT:-false}" == true ]]; then
    count=1
  else
    count="$(( $(<"$FAKE_ROOT/discovery-count") + 1 ))"
    printf '%s\n' "$count" >"$FAKE_ROOT/discovery-count"
    (( count > ${FAKE_DISCOVERY_FAILURES:-0} )) || exit 70
  fi
  case "${FAKE_TUNNEL_SET:-zero}" in
    zero) ;;
    one) printf '%s\n' aaaaaaaaaaaa ;;
    multiple) printf '%s\n' aaaaaaaaaaaa bbbbbbbbbbbb ;;
    invalid) printf '%s\n' not-a-container ;;
    *) exit 64 ;;
  esac
  exit
fi
if [[ "$1" == stop && "$2" == --time && "$3" == 2 ]]; then
  shift 3
  printf 'docker:stop:%s\n' "$*" >>"$FAKE_TRACE"
  count="$(( $(<"$FAKE_ROOT/stop-count") + 1 ))"
  printf '%s\n' "$count" >"$FAKE_ROOT/stop-count"
  if [[ "${FAKE_RECOVERY_SCENARIO:-}" == repeated-signal-cleanup && -e "$FAKE_ROOT/repeated-signal.triggered" && "$count" == 1 ]]; then
    timeout_parent="$PPID"
    recovery_pid="$(/usr/bin/ps -o ppid= -p "$timeout_parent")"
    recovery_pid="${recovery_pid//[[:space:]]/}"
    [[ "$recovery_pid" =~ ^[1-9][0-9]*$ ]] || exit 71
    /bin/kill -HUP "$recovery_pid"
    /bin/kill -INT "$recovery_pid"
    exit 70
  fi
  (( count > ${FAKE_STOP_FAILURES:-0} ))
  exit
fi
[[ "$1" == compose && "$2" == --project-name && "$3" == learncoding && "$4" == --env-file && "$5" == "$FAKE_ROOT/config/compose.env" && "$6" == -f && "$7" == "$FAKE_REPO/compose.yaml" ]] || exit 64
shift 7
if [[ "$*" == 'ps --services --status running cloudflared' ]]; then
  printf '%s\n' docker:probe:tunnel >>"$FAKE_TRACE"
  [[ "${FAKE_PROBE_SUCCEEDS:-true}" == true ]] || exit 70
  # Like real Compose: a stopped service is an empty list with exit status 0.
  if [[ "${FAKE_TUNNEL_RUNNING:-false}" == true ]]; then
    printf '%s\n' cloudflared
  fi
  exit 0
fi
exit 64
EOF
cat >"$work/repo/infra/ops/smoke-production.sh" <<'EOF'
#!/usr/bin/bash
# The minute-by-minute probe must never run the full smoke (it writes test data).
[[ "$*" == '--phase probe --startup-wait 8' ]] || { printf 'smoke:unexpected:%s\n' "$*" >>"$FAKE_TRACE"; exit 64; }
printf '%s\n' smoke:probe >>"$FAKE_TRACE"
[[ "${FAKE_HEALTHY:-false}" == true ]]
EOF
cat >"$work/repo/infra/ops/start-production-stack.sh" <<'EOF'
#!/usr/bin/bash
[[ "${DOCKER_HOST:-}" == unix:///var/run/docker.sock ]] || exit 96
[[ "${COMPOSE_PROFILES+x}" == x && "$COMPOSE_PROFILES" == "${FAKE_EXPECTED_PROFILES-}" ]] || exit 96
for ambient_name in DOCKER_CONTEXT DOCKER_TLS DOCKER_TLS_VERIFY DOCKER_CERT_PATH DOCKER_CONFIG \
  DOCKER_API_VERSION BUILDKIT_HOST COMPOSE_FILE COMPOSE_ENV_FILES COMPOSE_PATH_SEPARATOR COMPOSE_PROJECT_NAME; do
  [[ -z "${!ambient_name-}" ]] || exit 96
done
printf '%s\n' guarded:start >>"$FAKE_TRACE"
[[ "$*" == *'--recover-if-needed'* && "$*" == *'--startup-wait 5'* ]] || exit 64
if [[ "${FAKE_RECOVERY_SCENARIO:-}" == repeated-signal-cleanup ]]; then
  timeout_parent="$PPID"
  recovery_pid="$(/usr/bin/ps -o ppid= -p "$timeout_parent")"
  recovery_pid="${recovery_pid//[[:space:]]/}"
  [[ "$recovery_pid" =~ ^[1-9][0-9]*$ ]] || exit 71
  /bin/kill -TERM "$recovery_pid"
  : >"$FAKE_ROOT/repeated-signal.triggered"
  exit 1
fi
if [[ "${FAKE_START_EXIT:-1}" == 75 ]]; then
  exit 75
fi
printf '%s\n' guarded:quarantine >>"$FAKE_TRACE"
if [[ "${FAKE_START_STATE_CHANGE:-false}" == true ]]; then
  "$FAKE_ROOT/bin/python3.12" "$FAKE_REPO/infra/ops/ingress-control.py" --test-harness-root "$FAKE_ROOT" record-failure --now "$FAKE_NOW" >/dev/null
fi
if [[ "${FAKE_START_SUCCEEDS:-false}" == true ]]; then
  "$FAKE_ROOT/bin/python3.12" "$FAKE_REPO/infra/ops/ingress-control.py" --test-harness-root "$FAKE_ROOT" record-success
  exit 0
fi
exit "${FAKE_START_EXIT:-1}"
EOF
chmod 0755 "$work/bin/date" "$work/bin/python3.12" "$work/bin/timeout" "$work/bin/docker" "$work/repo/infra/ops/smoke-production.sh" "$work/repo/infra/ops/start-production-stack.sh"
export FAKE_ROOT="$work" FAKE_REPO="$work/repo" FAKE_TRACE="$work/trace"

control() {
  /usr/bin/python3.12 "$work/repo/infra/ops/ingress-control.py" --test-harness-root "$work" "$@"
}
reset_control() {
  control reset-recovery >/dev/null
}
run_recovery() {
  local ambient_mode="${12:-clean}"
  local -a bounded_environment=(COMPOSE_PROFILES=)
  case "$ambient_mode" in
    clean) ;;
    hostile-authority)
      bounded_environment=(DOCKER_HOST=tcp://attacker.invalid:2375 DOCKER_CONTEXT=attacker \
        DOCKER_TLS=1 COMPOSE_FILE=/attacker/compose.yaml COMPOSE_PROJECT_NAME=attacker COMPOSE_PROFILES=)
      ;;
    profiles:*) bounded_environment=("COMPOSE_PROFILES=${ambient_mode#profiles:}" "FAKE_EXPECTED_PROFILES=${ambient_mode#profiles:}") ;;
    *) fail "unknown ambient test mode: $ambient_mode" ;;
  esac
  : >"$work/trace"
  printf '0\n' >"$work/discovery-count"
  printf '0\n' >"$work/stop-count"
  printf '0\n' >"$work/date-count"
  rm -f "$work/lock-swap.done" "$work/repeated-signal.triggered"
  set +e
  env "${bounded_environment[@]}" FAKE_NOW="$1" FAKE_NEXT_NOW="${14:-$1}" FAKE_DOCKER_AVAILABLE="${2:-true}" FAKE_TUNNEL_SET="${3:-one}" \
    FAKE_TUNNEL_RUNNING="${4:-false}" FAKE_HEALTHY="${5:-false}" \
    FAKE_START_SUCCEEDS="${6:-false}" FAKE_PROBE_SUCCEEDS="${7:-true}" \
    FAKE_DISCOVERY_FAILURES="${8:-0}" FAKE_STOP_FAILURES="${9:-0}" \
    FAKE_START_EXIT="${10:-1}" FAKE_START_STATE_CHANGE="${11:-false}" \
    FAKE_RECOVERY_SCENARIO="${15:-}" \
    FAKE_TIMEOUT_TRACE="${13:-false}" "$subject" --test-harness-root "$work" \
    >"$work/stdout" 2>"$work/stderr"
  result=$?
  set -e
}
trace_count() { grep -Fxc -- "$1" "$work/trace" 2>/dev/null || true; }
assert_stopped() { grep -Fq 'docker:stop:' "$work/trace" || fail "$1 did not quarantine the tunnel"; }
assert_not_stopped() {
  ! grep -Fq 'docker:stop:' "$work/trace" || fail "$1 stopped the tunnel"
  [[ "$(trace_count guarded:start)" == 0 && "$(trace_count control:record-failure)" == 0 ]] || fail "$1 started recovery"
}
# Two earlier failed probes in a row, so the next failed probe is the third.
seed_probe_streak() {
  control record-probe-failure --now "$(($1 - 120))" >/dev/null
  control record-probe-failure --now "$(($1 - 60))" >/dev/null
}
outage_record() {
  if [[ -e "$work/control/docker-outage" ]]; then printf 'present\n'; else printf 'absent\n'; fi
}
probe_streak() {
  if [[ -e "$work/control/probe-failures.env" ]]; then
    sed -n 's/^consecutive_failures=//p' "$work/control/probe-failures.env"
  else
    printf '0\n'
  fi
}

# A slow Docker daemon is a failed probe, not proof that the site is down: the
# first two in a row leave the tunnel alone; the third fails closed as before.
reset_control
run_recovery 50 false one
(( result == 0 )) || fail 'one Docker probe timeout was not timer-safe'
assert_not_stopped 'first Docker probe timeout'
[[ "$(probe_streak)" == 1 ]] || fail 'first Docker probe timeout was not counted'
run_recovery 110 false one
(( result == 0 )) || fail 'second Docker probe timeout was not timer-safe'
assert_not_stopped 'second Docker probe timeout'
[[ "$(probe_streak)" == 2 ]] || fail 'second Docker probe timeout was not counted'
run_recovery 170 false one
(( result != 0 )) || fail 'third Docker probe timeout in a row must fail closed'
[[ "$(trace_count control:record-failure)" == 0 ]] || fail 'Docker deferral mutated recovery state'
assert_stopped 'Docker unavailability cleanup'
# The same outage alerts once: later runs still try to stop the tunnel, quietly.
for tick in 230 290; do
  run_recovery "$tick" false one
  (( result == 0 )) || fail 'the same Docker outage alerted again'
  [[ "$(trace_count guarded:start)" == 0 && "$(trace_count control:record-failure)" == 0 ]] || fail 'a known Docker outage started recovery'
  assert_stopped 'known Docker outage'
  grep -Fq 'Docker is still unavailable' "$work/stderr" || fail 'known Docker outage was not reported'
done
run_recovery 350 false one false false false true 10 0
(( result == 0 )) || fail 'known Docker outage that cannot stop the tunnel alerted again'
grep -Fq 'did not take the order to stop the tunnel' "$work/stderr" || fail 'failed stop during a known Docker outage was not reported'
# A healthy probe ends the outage, so the next one alerts again.
run_recovery 410 true one true true false
(( result == 0 )) || fail 'healthy probe after a Docker outage failed'
[[ "$(outage_record)" == absent ]] || fail 'healthy probe did not end the Docker outage'
seed_probe_streak 470
run_recovery 470 false one
(( result != 0 )) || fail 'a new Docker outage did not alert'
reset_control

run_recovery 100 true one false false false
(( result == 0 )) || fail 'first setup failure was not timer-safe'
[[ "$(control status --now 130)" == recovery-ready:1 ]] || fail 'setup failure did not become eligible'
run_recovery 130 false one
(( result != 0 )) || fail 'Docker unavailability during an eligible retry did not fail closed'
[[ "$(control status --now 130)" == recovery-ready:1 ]] || fail 'Docker unavailability consumed an application recovery attempt'
[[ "$(trace_count control:record-failure)" == 0 ]] || fail 'Docker unavailability persisted a false application failure'
assert_stopped 'Docker unavailability during an eligible retry'
run_recovery 190 false one
(( result == 0 )) || fail 'the same Docker outage alerted again during an eligible retry'
[[ "$(control status --now 190)" == recovery-ready:1 ]] || fail 'a known Docker outage consumed an application recovery attempt'
assert_stopped 'known Docker outage during an eligible retry'
# Docker answers again: the retry runs, and its record ends the outage.
run_recovery 250 true one false false false
(( result == 0 )) || fail 'retry after a Docker outage was not timer-safe'
[[ "$(trace_count control:record-failure)" == 1 && "$(outage_record)" == absent ]] || fail 'retry after a Docker outage did not end the outage'
# The same while recovery waits: Docker takes neither the list nor the stop order.
run_recovery 260 false one false false false true 10 0
(( result != 0 )) || fail 'Docker outage during backoff did not alert'
[[ "$(outage_record)" == present ]] || fail 'Docker outage during backoff was not recorded'
run_recovery 270 false one false false false true 10 0
(( result == 0 )) || fail 'the same Docker outage alerted again during backoff'
[[ "$(control status --now 270)" == recovery-wait:40 ]] || fail 'Docker outage during backoff changed recovery state'
run_recovery 280 true one
(( result == 0 )) || fail 'backoff after a Docker outage failed'
assert_stopped 'backoff after a Docker outage'
[[ "$(outage_record)" == absent ]] || fail 'backoff did not end the Docker outage'
# Docker answers but will not stop the tunnel: that is not an outage, always alert.
for tick in 285 286; do
  run_recovery "$tick" true one false false false true 0 10
  (( result != 0 )) || fail 'a tunnel that cannot be stopped during backoff was accepted'
  [[ "$(outage_record)" == absent ]] || fail 'a refused stop was recorded as a Docker outage'
done
reset_control

attempt_times=(100 130 190 310)
expected_waits=(30 60 120 240)
for index in 0 1 2 3; do
  run_recovery "${attempt_times[$index]}" true one false false false
  (( result == 0 )) || fail "failure $((index + 1)) must be timer-safe"
  [[ "$(trace_count control:record-failure)" == 1 ]] || fail "failure $((index + 1)) was not persisted exactly once"
  assert_stopped "failure $((index + 1))"
  status="$(control status --now "${attempt_times[$index]}")"
  [[ "$status" == "recovery-wait:${expected_waits[$index]}" ]] || fail "failure $((index + 1)) backoff drifted: $status"
  if (( index == 0 )); then
    run_recovery 101 true one false false true
    (( result == 0 )) || fail 'backoff invocation failed'
    [[ "$(trace_count guarded:start)" == 0 && "$(trace_count control:record-failure)" == 0 ]] || fail 'backoff performed an eligible attempt'
    assert_stopped backoff
  fi
done

run_recovery 550 true one false false false
(( result != 0 )) || fail 'fifth failure did not terminal-alert'
[[ "$(trace_count control:record-failure)" == 1 ]] || fail 'fifth failure was not persisted exactly once'
[[ "$(control status --now 550)" == recovery-exhausted ]] || fail 'fifth failure did not exhaust recovery'
assert_stopped 'fifth failure'

run_recovery 800 true one false false true
(( result == 0 )) || fail 'post-exhaustion invocation must be a no-op'
[[ "$(trace_count guarded:start)" == 0 && "$(trace_count control:record-failure)" == 0 ]] || fail 'post-exhaustion invocation attempted recovery'
assert_stopped post-exhaustion

# Exhaustion alerts once (the failing fifth run above); later slow retries are
# quiet: a failed hourly retry exits 0 and waits another hour.
run_recovery 4150 true one false false false
(( result == 0 )) || fail 'failed slow retry after exhaustion alerted again'
[[ "$(trace_count guarded:start)" == 1 && "$(trace_count control:record-failure)" == 1 ]] || fail 'slow retry after exhaustion did not run exactly one guarded attempt'
assert_stopped 'failed slow retry'
[[ "$(control status --now 7749)" == recovery-exhausted ]] || fail 'failed slow retry did not wait another hour'
[[ "$(control status --now 7750)" == recovery-exhausted-ready ]] || fail 'failed slow retry was not rescheduled an hour later'
run_recovery 7750 true zero false false true
(( result == 0 )) || fail 'successful slow retry failed'
[[ "$(trace_count guarded:start)" == 1 && "$(trace_count control:record-success)" == 1 ]] || fail 'successful slow retry evidence drifted'
[[ "$(control status --now 7750)" == clear ]] || fail 'successful slow retry did not clear exhaustion'

# An exhausted marker written before the upgrade (no time in it) is retried, not rejected.
reset_control
printf '%s\n' codestead-ingress-recovery-exhausted-v1 >"$work/control/recovery-exhausted"
chmod 0600 "$work/control/recovery-exhausted"
run_recovery 600 true zero false false false
(( result == 0 )) || fail 'legacy exhausted marker retry was not quiet'
[[ "$(trace_count guarded:start)" == 1 && "$(trace_count control:record-failure)" == 1 ]] || fail 'legacy exhausted marker was not retried'
[[ "$(control status --now 600)" == recovery-exhausted ]] || fail 'legacy exhausted marker retry was not rescheduled'

reset_control
[[ "$(control status --now 900)" == clear ]] || fail 'explicit reset did not clear exhaustion'
run_recovery 900 true zero false false true
(( result == 0 )) || fail 'successful guarded recovery failed after reset'
[[ "$(trace_count guarded:start)" == 1 && "$(trace_count control:record-success)" == 1 ]] || fail 'successful guarded recovery evidence drifted'

reset_control
run_recovery 950 true one false false false true 0 0 75 false
(( result == 0 )) || fail 'guarded-start lock contention was not timer-neutral'
[[ "$(trace_count guarded:start)" == 1 && "$(trace_count control:record-failure)" == 0 ]] || fail 'guarded-start lock contention mutated recovery evidence'
[[ "$(control status --now 950)" == clear ]] || fail 'guarded-start lock contention changed recovery state'
[[ "$(trace_count guarded:quarantine)" == 0 && "$(trace_count docker:stop:aaaaaaaaaaaa)" == 0 ]] || fail 'guarded-start lock contention interfered with the winning release'

reset_control
run_recovery 975 true one false false false true 0 0 1 true
(( result == 0 )) || fail 'state change before recovery persistence was not timer-neutral'
[[ "$(trace_count guarded:start)" == 1 && "$(trace_count control:record-failure)" == 1 ]] || fail 'state-change race double-counted or lost recovery evidence'
[[ "$(control status --now 975)" == recovery-wait:30 ]] || fail 'state-change race did not preserve the winning transaction state'
[[ "$(trace_count guarded:quarantine)" == 1 ]] || fail 'the winning guarded transaction did not own quarantine'

reset_control
run_recovery 980 true one false false false true 0 0 1 false clean false 1010
(( result == 0 )) || fail 'advancing-clock recovery attempt was not timer-neutral'
[[ "$(trace_count control:record-failure)" == 1 ]] || fail 'advancing-clock failure was not persisted exactly once'
[[ "$(trace_count control-now:status:1010)" == 1 ]] || fail 'final control status did not use a fresh trusted clock under the release lock'
[[ "$(trace_count control-now:record-failure:1010)" == 1 ]] || fail 'failure backoff was anchored to the fresh trusted clock'
[[ "$(control status --now 1010)" == recovery-wait:30 ]] || fail 'failure backoff elapsed during the guarded attempt instead of starting after it'

reset_control
run_recovery 1050 true one false false false true 0 0 1 false clean false 1049
(( result != 0 )) || fail 'regressing recovery clock was accepted'
grep -Fq 'recovery clock regressed under the release lock' "$work/stderr" \
  || fail 'regressing recovery clock did not fail with the reviewed diagnostic'
[[ "$(trace_count control:record-failure)" == 0 ]] || fail 'regressing recovery clock mutated backoff state'
[[ "$(control status --now 1050)" == clear ]] || fail 'regressing recovery clock changed recovery evidence'
assert_stopped 'regressing recovery clock cleanup'

reset_control
control record-probe-failure --now 990 >/dev/null
run_recovery 1000 true one true true false
(( result == 0 )) || fail 'healthy fast path failed'
[[ "$(probe_streak)" == 0 ]] || fail 'healthy probe did not reset the failed-probe count'
[[ "$(trace_count smoke:probe)" == 1 && "$(grep -c '^smoke:' "$work/trace")" == 1 ]] || fail 'healthy path did not run exactly one light probe'
[[ "$(trace_count guarded:start)" == 0 && "$(trace_count control:record-success)" == 0 && "$(trace_count docker:stop:aaaaaaaaaaaa)" == 0 ]] || fail 'healthy path was not a true no-op'
run_recovery 1001 true one true true false
(( result == 0 )) || fail 'repeated healthy timer tick failed'
[[ "$(trace_count guarded:start)" == 0 && "$(trace_count control:record-success)" == 0 && "$(trace_count docker:stop:aaaaaaaaaaaa)" == 0 ]] || fail 'repeated healthy timer tick restarted or mutated the stack'

reset_control
run_recovery 1005 true one true true false true 0 0 1 false hostile-authority
(( result == 0 )) || fail 'reviewed local Docker/Compose authority was not restored from hostile ambient values'
[[ "$(trace_count smoke:probe)" == 1 ]] || fail 'authority binding did not reach the healthy probe'
[[ "$(trace_count guarded:start)" == 0 && "$(trace_count docker:stop:aaaaaaaaaaaa)" == 0 ]] || fail 'authority binding changed healthy no-op behavior'

# systemd sets COMPOSE_PROFILES from compose.env. Each supported set must keep a
# healthy site up and reach the guarded start, which selects the services by it.
for profiles in uploads piston uploads,piston; do
  reset_control
  run_recovery 1010 true one true true false true 0 0 1 false "profiles:$profiles"
  (( result == 0 )) || fail "healthy site with the $profiles profiles was rejected"
  assert_not_stopped "healthy site with the $profiles profiles"
  run_recovery 1011 true zero false false true true 0 0 1 false "profiles:$profiles"
  (( result == 0 )) || fail "guarded recovery with the $profiles profiles failed"
  [[ "$(trace_count guarded:start)" == 1 && "$(trace_count control:record-success)" == 1 ]] \
    || fail "guarded recovery did not receive the $profiles profiles"
done
for profiles in operations piston,uploads 'uploads, piston' '*' ','; do
  reset_control
  run_recovery 1012 true one true true false true 0 0 1 false "profiles:$profiles"
  (( result != 0 )) || fail "unsupported COMPOSE_PROFILES was accepted: $profiles"
  [[ "$(trace_count guarded:start)" == 0 && "$(trace_count control:record-failure)" == 0 ]] || fail 'unsupported profiles reached recovery mutation'
done

reset_control
: >"$work/trace"
printf '0\n' >"$work/discovery-count"
printf '0\n' >"$work/stop-count"
lock_ready="$work/lock-ready"
lock_release="$work/lock-release"
mkfifo "$lock_release"
(
  trap - EXIT HUP INT TERM
  exec 9<>"$work/run/codestead-release.lock"
  /usr/bin/flock --exclusive 9
  : >"$lock_ready"
  IFS= read -r _ <"$lock_release" || true
) &
lock_holder_pid=$!
for _ in {1..100}; do
  [[ -e "$lock_ready" ]] && break
  /usr/bin/sleep 0.01
done
[[ -e "$lock_ready" ]] || fail 'normal-start lock holder did not become ready'
concurrent_pids=()
for tick in 1 2 3 4 5; do
  FAKE_NOW=1050 FAKE_DOCKER_AVAILABLE=true FAKE_TUNNEL_SET=zero \
    FAKE_TUNNEL_RUNNING=false FAKE_HEALTHY=false FAKE_START_SUCCEEDS=false \
    FAKE_PROBE_SUCCEEDS=true FAKE_DISCOVERY_FAILURES=0 FAKE_STOP_FAILURES=0 \
    FAKE_START_EXIT=1 FAKE_START_STATE_CHANGE=false FAKE_NO_COUNT=true \
    "$subject" --test-harness-root "$work" >"$work/concurrent-$tick.stdout" 2>"$work/concurrent-$tick.stderr" &
  concurrent_pids+=("$!")
done
concurrent_result=0
for pid in "${concurrent_pids[@]}"; do
  wait "$pid" || concurrent_result=1
done
printf '%s\n' release >"$lock_release"
wait "$lock_holder_pid" || fail 'normal-start lock holder failed'
lock_holder_pid=
(( concurrent_result == 0 )) || fail 'concurrent timer tick failed during a normal start'
[[ "$(trace_count docker:discover:tunnel)" == 5 ]] || fail 'five concurrent timer ticks did not reach the serialized decision point'
[[ "$(trace_count guarded:start)" == 0 && "$(trace_count control:record-failure)" == 0 && "$(trace_count docker:stop:aaaaaaaaaaaa)" == 0 ]] || fail 'concurrent timer ticks interfered with the normal start transaction'
[[ "$(control status --now 1050)" == clear ]] || fail 'concurrent timer ticks mutated recovery state'

# A failed probe while a release owns the lock is neither counted nor acted on.
reset_control
seed_probe_streak 1060
rm -f "$lock_ready"
(
  trap - EXIT HUP INT TERM
  exec 9<>"$work/run/codestead-release.lock"
  /usr/bin/flock --exclusive 9
  : >"$lock_ready"
  IFS= read -r _ <"$lock_release" || true
) &
lock_holder_pid=$!
for _ in {1..100}; do
  [[ -e "$lock_ready" ]] && break
  /usr/bin/sleep 0.01
done
[[ -e "$lock_ready" ]] || fail 'release lock holder did not become ready'
run_recovery 1060 true one true false false
printf '%s\n' release >"$lock_release"
wait "$lock_holder_pid" || fail 'release lock holder failed'
lock_holder_pid=
(( result == 0 )) || fail 'failed probe during a release was not timer-neutral'
assert_not_stopped 'failed probe during a release'
[[ "$(probe_streak)" == 2 && "$(trace_count control:record-probe-failure)" == 0 ]] || fail 'failed probe during a release changed the failed-probe count'

# A running tunnel whose health probe fails is only cut on the third failure in a row.
reset_control
run_recovery 1100 true one true false false
(( result == 0 )) || fail 'first failed probe of a running tunnel must be timer-safe'
assert_not_stopped 'first failed probe of a running tunnel'
grep -Fq 'health probe failed (1 of 3 in a row)' "$work/stderr" || fail 'first failed probe was not reported'
run_recovery 1160 true one true false false
(( result == 0 )) || fail 'second failed probe of a running tunnel must be timer-safe'
assert_not_stopped 'second failed probe of a running tunnel'
run_recovery 1220 true one true false false
(( result == 0 )) || fail 'third failed probe must enter timer-safe backoff'
[[ "$(trace_count control:record-failure)" == 1 && "$(trace_count guarded:start)" == 1 ]] || fail 'failed readiness proof was not recorded exactly once'
assert_stopped 'third failed probe of a running tunnel'
[[ "$(probe_streak)" == 0 ]] || fail 'recorded recovery failure did not clear the failed-probe count'

# A healthy probe in between restarts the count.
reset_control
run_recovery 1300 true one true false false
run_recovery 1360 true one true false false
run_recovery 1420 true one true true false
(( result == 0 )) || fail 'healthy probe after two failures failed'
run_recovery 1480 true one true false false
(( result == 0 )) || fail 'failed probe after a healthy one must be timer-safe'
assert_not_stopped 'failed probe after a healthy one'
[[ "$(probe_streak)" == 1 ]] || fail 'healthy probe did not restart the failed-probe count'

# A tunnel that is not running at all is recovered straight away, uncounted.
reset_control
run_recovery 1500 true one false false false
(( result == 0 )) || fail 'stopped tunnel recovery was not timer-safe'
[[ "$(trace_count guarded:start)" == 1 && "$(trace_count control:record-probe-failure)" == 0 ]] || fail 'stopped tunnel waited for a probe streak'

# A malformed failed-probe count is a script error and keeps failing closed.
reset_control
printf '%s\n' schema=1 consecutive_failures=9 last_failure_epoch=0 >"$work/control/probe-failures.env"
chmod 0600 "$work/control/probe-failures.env"
run_recovery 1550 true one true false false
(( result != 0 )) || fail 'malformed failed-probe count was accepted'
assert_stopped 'malformed failed-probe count'
rm -f -- "$work/control/probe-failures.env"

reset_control
run_recovery 1200 true zero false false false
(( result == 0 )) || fail 'zero-tunnel failure was not timer-safe'
[[ "$(trace_count control:record-failure)" == 1 ]] || fail 'zero-tunnel failure was not persisted exactly once'
(( $(trace_count docker:discover:tunnel) >= 2 )) || fail 'zero-tunnel quarantine evidence drifted'
[[ "$(trace_count docker:stop:aaaaaaaaaaaa)" == 0 ]] || fail 'zero-tunnel case invented a stop target'

reset_control
run_recovery 1300 true multiple false false false
(( result == 0 )) || fail 'multiple-tunnel failure was not timer-safe'
grep -Fxq 'docker:stop:aaaaaaaaaaaa bbbbbbbbbbbb' "$work/trace" || fail 'multiple tunnel IDs were not all stopped'

reset_control
run_recovery 1350 true invalid false false false
(( result != 0 )) || fail 'invalid tunnel identity was silently accepted'
[[ "$(trace_count control:record-failure)" == 0 && "$(control status --now 1350)" == clear ]] || fail 'invalid tunnel identity consumed a recovery attempt'
[[ "$(trace_count docker:stop:not-a-container)" == 0 ]] || fail 'invalid tunnel identity reached docker stop'

reset_control
seed_probe_streak 1400
run_recovery 1400 true one false false false true 1 0
(( result == 0 )) || fail 'one transient discovery failure was not recovered'
(( $(<"$work/discovery-count") >= 2 )) || fail 'discovery cleanup did not retry'
[[ "$(trace_count control:record-failure)" == 1 ]] || fail 'recovered discovery failure was not persisted exactly once'
assert_stopped 'transient discovery failure'

reset_control
seed_probe_streak 1450
run_recovery 1450 true one false false false true 10 0
(( result != 0 )) || fail 'persistent discovery uncertainty was silently accepted'
[[ "$(trace_count control:record-failure)" == 0 && "$(control status --now 1450)" == clear ]] || fail 'persistent discovery uncertainty consumed a recovery attempt'

reset_control
run_recovery 1475 true one false false false true 0 10
(( result != 0 )) || fail 'persistent stop uncertainty was silently accepted'
(( $(<"$work/stop-count") >= 2 )) || fail 'persistent stop uncertainty did not exhaust bounded retries'
[[ "$(trace_count control:record-failure)" == 0 && "$(control status --now 1475)" == clear ]] || fail 'persistent stop uncertainty consumed a recovery attempt'

reset_control
run_recovery 1500 true one false false false true 0 1
(( result == 0 )) || fail 'one transient stop failure was not recovered'
(( $(<"$work/stop-count") >= 2 )) || fail 'stop cleanup did not retry'
[[ "$(trace_count control:record-failure)" == 1 ]] || fail 'stop recovery state persistence drifted'
assert_stopped 'transient stop failure'

reset_control
seed_probe_streak 1600
run_recovery 1600 true one false false false false
(( result == 0 )) || fail 'probe failure should enter timer-safe backoff'
[[ "$(trace_count control:record-failure)" == 1 && "$(trace_count guarded:start)" == 1 ]] || fail 'probe failure state mutation drifted'
assert_stopped 'probe failure'

reset_control
printf '%s\n' malformed >"$work/control/recovery-state.env"
chmod 0600 "$work/control/recovery-state.env"
run_recovery 1700 true one
(( result != 0 )) || fail 'malformed recovery state was accepted'
[[ "$(trace_count control:record-failure)" == 0 ]] || fail 'malformed state was mutated'
assert_stopped 'malformed state'
rm -f -- "$work/control/recovery-state.env"

reset_control
control quarantine-create
run_recovery 1800 true one false false true
(( result == 0 )) || fail 'release quarantine should defer recovery'
[[ "$(trace_count guarded:start)" == 0 && "$(trace_count control:record-failure)" == 0 ]] || fail 'release quarantine invoked recovery'
assert_stopped 'release quarantine'
# Under a release quarantine a tunnel that cannot be stopped alerts on every run.
for tick in 1801 1802; do
  run_recovery "$tick" false one false false false true 10 0
  (( result != 0 )) || fail 'release quarantine that cannot stop the tunnel was accepted'
  [[ "$(outage_record)" == absent ]] || fail 'release quarantine recorded a Docker outage'
done
control quarantine-clear

expect_fail_closed_mutation() {
  local label="$1" setup="$2" teardown="$3"
  reset_control
  eval "$setup"
  run_recovery 1900 true one false false true
  eval "$teardown"
  (( result != 0 )) || fail "$label mutation was accepted"
  [[ "$(trace_count control:record-failure)" == 0 ]] || fail "$label mutation changed recovery state"
  assert_stopped "$label mutation"
}

expect_fail_closed_mutation input-writable \
  'chmod 0666 "$work/repo/infra/ops/smoke-production.sh"' \
  'chmod 0755 "$work/repo/infra/ops/smoke-production.sh"'
expect_fail_closed_mutation input-nonexecutable \
  'chmod 0644 "$work/repo/infra/ops/smoke-production.sh"' \
  'chmod 0755 "$work/repo/infra/ops/smoke-production.sh"'
expect_fail_closed_mutation input-hardlink \
  'ln "$work/repo/compose.yaml" "$work/compose-hardlink"' \
  'rm -f -- "$work/compose-hardlink"'
expect_fail_closed_mutation input-symlink \
  'mv "$work/repo/infra/ops/smoke-production.sh" "$work/repo/infra/ops/smoke-production.real"; ln -s smoke-production.real "$work/repo/infra/ops/smoke-production.sh"' \
  'rm -f -- "$work/repo/infra/ops/smoke-production.sh"; mv "$work/repo/infra/ops/smoke-production.real" "$work/repo/infra/ops/smoke-production.sh"'
expect_fail_closed_mutation input-wrong-owner \
  'chown 65534:65534 "$work/config/compose.env"' \
  'chown 0:0 "$work/config/compose.env"'
expect_fail_closed_mutation input-writable-ancestor \
  'chmod 0770 "$work/config"' \
  'chmod 0700 "$work/config"'
expect_fail_closed_mutation command-writable \
  'chmod 0777 "$work/bin/python3.12"' \
  'chmod 0755 "$work/bin/python3.12"'
expect_fail_closed_mutation command-hardlink \
  'ln "$work/bin/python3.12" "$work/python-hardlink"' \
  'rm -f -- "$work/python-hardlink"'
expect_fail_closed_mutation command-symlink \
  'mv "$work/bin/python3.12" "$work/bin/python3.12.real"; ln -s python3.12.real "$work/bin/python3.12"' \
  'rm -f -- "$work/bin/python3.12"; mv "$work/bin/python3.12.real" "$work/bin/python3.12"'
expect_fail_closed_mutation command-wrong-owner \
  'chown 65534:65534 "$work/bin/python3.12"' \
  'chown 0:0 "$work/bin/python3.12"'

reset_control
rm -f "$work/run/codestead-release.lock"
run_recovery 1940 true one true true false
(( result != 0 )) || fail 'missing release lock was created and accepted by recovery'
[[ ! -e "$work/run/codestead-release.lock" && ! -L "$work/run/codestead-release.lock" ]] || fail 'recovery created the missing release lock'
[[ ! -s "$work/trace" ]] || fail 'missing recovery lock reached runtime or control mutation'

mkfifo "$work/run/codestead-release.lock"
run_recovery 1945 true one true true false
(( result != 0 )) || fail 'FIFO release lock was accepted by recovery'
[[ -p "$work/run/codestead-release.lock" ]] || fail 'recovery replaced the FIFO release lock'
[[ ! -s "$work/trace" ]] || fail 'FIFO recovery lock reached runtime or control mutation'
rm "$work/run/codestead-release.lock"

printf '%s' sentinel >"$work/lock-sentinel"
chmod 0600 "$work/lock-sentinel"
ln -s "$work/lock-sentinel" "$work/run/codestead-release.lock"
run_recovery 1946 true one true true false
(( result != 0 )) || fail 'symlink release lock was accepted by recovery'
[[ ! -s "$work/trace" ]] || fail 'symlink recovery lock reached runtime or control mutation'
rm "$work/run/codestead-release.lock" "$work/lock-sentinel"

printf '%s' sentinel >"$work/lock-sentinel"
chmod 0600 "$work/lock-sentinel"
ln "$work/lock-sentinel" "$work/run/codestead-release.lock"
run_recovery 1947 true one true true false
(( result != 0 )) || fail 'hardlinked release lock was accepted by recovery'
[[ ! -s "$work/trace" ]] || fail 'hardlinked recovery lock reached runtime or control mutation'
rm "$work/run/codestead-release.lock" "$work/lock-sentinel"

: >"$work/run/codestead-release.lock"
chmod 0644 "$work/run/codestead-release.lock"
run_recovery 1948 true one true true false
(( result != 0 )) || fail 'wrong-mode release lock was accepted by recovery'
[[ ! -s "$work/trace" ]] || fail 'wrong-mode recovery lock reached runtime or control mutation'

chmod 0600 "$work/run/codestead-release.lock"
chown 65534:65534 "$work/run/codestead-release.lock"
run_recovery 1949 true one true true false
(( result != 0 )) || fail 'wrong-owner release lock was accepted by recovery'
[[ ! -s "$work/trace" ]] || fail 'wrong-owner recovery lock reached runtime or control mutation'
chown 0:0 "$work/run/codestead-release.lock"

run_recovery 1949 true one false false false true 0 0 1 false clean false 1949 lock-path-swap
(( result != 0 )) || fail 'release lock path swap after open was accepted by recovery'
[[ -f "$work/run/codestead-release.lock.detached" ]] || fail 'recovery lock path-swap hook did not execute'
[[ "$(control status --now 1949)" == clear ]] || fail 'recovery lock path swap mutated control state'
rm -f "$work/run/codestead-release.lock" "$work/run/codestead-release.lock.detached"
: >"$work/run/codestead-release.lock"
chmod 0600 "$work/run/codestead-release.lock"

reset_control
run_recovery 1949 true one false false false true 0 0 1 false clean false 1949 repeated-signal-cleanup
(( result == 143 )) || fail "repeated recovery cleanup signals changed the first TERM status: $result"
(( $(<"$work/stop-count") >= 2 )) || fail 'repeated signals aborted bounded recovery quarantine'

rm -f "$work/run/codestead-release.lock"
: >"$work/run/codestead-release.lock"
chmod 0600 "$work/run/codestead-release.lock"

reset_control
chmod 1777 "$work/run"
run_recovery 1950 true one true true false
chmod 0700 "$work/run"
(( result == 0 )) || fail 'the expected root-owned sticky release-lock parent was rejected'
[[ "$(trace_count guarded:start)" == 0 && "$(trace_count docker:stop:aaaaaaaaaaaa)" == 0 ]] || fail 'sticky release-lock parent changed healthy no-op behavior'

reset_control
chmod 0777 "$work/run"
run_recovery 1960 true one true true false
chmod 0700 "$work/run"
(( result != 0 )) || fail 'non-sticky writable release-lock parent was accepted'
[[ "$(trace_count control:record-failure)" == 0 && "$(trace_count docker:stop:aaaaaaaaaaaa)" == 0 ]] || fail 'untrusted release-lock ancestry triggered unsafe mutation'

reset_control
seed_probe_streak 1970
run_recovery 1970 true one true false false true 0 1 1 false clean true
(( result == 0 )) || fail 'forced worst-case eligible failure was not timer-safe'
[[ "$(trace_count control:record-failure)" == 1 ]] || fail 'forced worst-case path did not persist exactly one failure'
mapfile -t actual_deadline_trace < <(grep '^timeout:' "$work/trace")
expected_deadline_trace=(
  timeout:5:kill-after:0
  timeout:5:kill-after:0
  timeout:5:kill-after:0
  timeout:5:kill-after:0
  timeout:10:kill-after:0
  timeout:5:kill-after:0
  timeout:5:kill-after:0
  timeout:25:kill-after:5
  timeout:5:kill-after:0
  timeout:5:kill-after:0
  timeout:5:kill-after:0
  timeout:10:kill-after:0
  timeout:5:kill-after:0
  timeout:5:kill-after:0
  timeout:5:kill-after:0
  timeout:5:kill-after:0
  timeout:5:kill-after:0
)
[[ "${actual_deadline_trace[*]}" == "${expected_deadline_trace[*]}" ]] || fail 'forced worst-case deadline trace drifted'
traced_seconds=0
for deadline_entry in "${actual_deadline_trace[@]}"; do
  IFS=: read -r _ deadline _ kill_after <<<"$deadline_entry"
  traced_seconds=$((traced_seconds + deadline + kill_after))
done
(( traced_seconds == 120 )) || fail "forced worst-case trace was ${traced_seconds}s instead of 120s"

grep -Fqx 'TimeoutStartSec=180s' "$service" || fail 'systemd recovery timeout drifted'
grep -Fqx 'readonly recovery_attempt_budget_seconds=120' "$subject" || fail 'recovery attempt budget drifted'
grep -Fqx 'readonly recovery_cleanup_budget_seconds=20' "$subject" || fail 'recovery cleanup budget drifted'
grep -Fqx 'readonly systemd_deadline_seconds=180' "$subject" || fail 'recovery systemd budget drifted'
grep -Fqx 'readonly health_smoke_deadline_seconds=10' "$subject" || fail 'health smoke probe timeout drifted'
grep -Fqx 'readonly docker_deadline_seconds=5' "$subject" || fail 'Docker probe timeout drifted'
grep -Fq 'exec 8<"$release_lock_file"' "$subject" || fail 'recovery does not open the release lock without creation'
! grep -Fq 'exec 8<>"$release_lock_file"' "$subject" || fail 'recovery can still create the release lock while opening it'

max_attempt_seconds=$((5 + 5 + (5 + 5 + 10) + (5 + 5) + (25 + 5) + (5 + 5 + 5 + 10 + (2 * (5 + 5)) + 5)))
cleanup_seconds=$((2 * (5 + 5)))
(( max_attempt_seconds == 120 && max_attempt_seconds + cleanup_seconds < 180 )) || fail 'recovery deadline can preempt quarantine or failure persistence'

printf '%s\n' 'ingress-recovery-tests-ok'
