#!/usr/bin/env bash
set -Eeuo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
smoke="$repo_root/infra/ops/smoke-production.sh"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

mkdir -p "$work/bin"
compose_env="$work/compose.env"
compose_file="$work/compose.yaml"
touch "$compose_env" "$compose_file"

cat >"$work/bin/docker" <<'EOF'
#!/usr/bin/env bash
set -Eeuo pipefail

{
  printf '%s' "${1:-}"
  shift || true
  printf '\t%s' "$@"
  printf '\n'
} >>"$FAKE_DOCKER_LOG"

unknown() {
  echo "fake docker rejected unknown command" >&2
  exit 64
}

[[ "${1:-}" == "--env-file" ]] || unknown
[[ "${2:-}" == "$EXPECTED_COMPOSE_ENV" ]] || unknown
[[ "${3:-}" == "-f" ]] || unknown
[[ "${4:-}" == "$EXPECTED_COMPOSE_FILE" ]] || unknown
shift 4

scenario="${FAKE_SCENARIO:?}"
phase="${FAKE_SMOKE_PHASE:?}"

# compose.env is the only source of the profiles; Compose lets a variable in the
# environment win over it, also an empty one.
[[ -z "${COMPOSE_PROFILES+x}" ]] || unknown

workers=(reward-worker file-erasure-worker mail-worker regrade-worker exam-finalization-worker
  practice-runner-recovery-worker project-review-correction-worker)
services=(cloudflared "${workers[@]}" app postgres)
case "$scenario" in
  piston*) services+=(piston) ;;
  uploads,piston*) services+=(scan-worker piston clamav) ;;
  uploads*) services+=(scan-worker clamav) ;;
esac

if [[ "$#" == 2 && "$1" == "config" && "$2" == "--services" ]]; then
  for service in "${services[@]}"; do
    [[ "$scenario" != missing-file-erasure || "$service" != file-erasure-worker ]] || continue
    [[ "$scenario" != missing-reward || "$service" != reward-worker ]] || continue
    printf '%s\n' "$service"
  done
  case "$scenario" in
    forbidden-clamav) printf '%s\n' clamav ;;
    retired-runner-gateway) printf '%s\n' runner-egress-gateway ;;
    forbidden-scan-worker) printf '%s\n' scan-worker ;;
  esac
  exit 0
fi

# One call lists every container of the project, also stopped, orphaned and
# one-off ones.
if [[ "$#" == 4 && "$1" == "ps" && "$2" == "--all" && "$3" == "--format" && \
  "$4" == '{{.Service}}|{{.State}}|{{.Health}}|{{.Label "com.docker.compose.oneoff"}}' ]]; then
  for service in "${services[@]}"; do
    state=running
    health=healthy
    case "$scenario|$service" in
      stopped-reward\|reward-worker | stopped-file-erasure\|file-erasure-worker) state=exited; health= ;;
      stopped-tunnel\|cloudflared) state=exited; health= ;;
      piston-stopped\|piston) state=exited ;;
      piston-restarting\|piston) state=restarting ;;
      piston-container-missing\|piston) continue ;;
      worker-unhealthy\|reward-worker | uploads-scanner-unhealthy\|clamav) health=unhealthy ;;
      uploads-scan-worker-unhealthy\|scan-worker) health=unhealthy ;;
      worker-starting\|mail-worker) health=starting ;;
      worker-missing-health\|regrade-worker) health= ;;
      tunnel-unhealthy\|cloudflared) health=unhealthy ;;
    esac
    # Kata has no exec, so the piston service has no Docker health check.
    [[ "$service" != piston ]] || health=
    if [[ "$phase" == internal && "$service" == cloudflared && "$scenario" != tunnel-exposed-early ]]; then
      state=exited
      health=
    fi
    printf '%s|%s|%s|False\r\n' "$service" "$state" "$health"
  done
  case "$scenario" in
    stopped-clamav) printf '%s\n' 'clamav|exited||False' ;;
    stopped-scan-worker) printf '%s\n' 'scan-worker|exited||False' ;;
    stopped-extra) printf '%s\n' 'stale-worker|exited||False' ;;
    running-extra) printf '%s\n' 'stale-worker|running||False' ;;
    unconfigured-piston) printf '%s\n' 'piston|running||False' ;;
    worker-extra-health) printf '%s\n' 'reward-worker|running|unhealthy|False' ;;
    one-off-job) printf '%s\n' 'lifecycle|running||True' 'migrate|exited||True' ;;
  esac
  exit 0
fi

if [[ "$#" == 6 && "$1" == "exec" && "$2" == "-T" && "$3" == "app" && \
  "$4" == "node" && "$5" == "-e" ]]; then
  node_program="$6"
  if [[ "$node_program" == *"/health/ready"* ]]; then
    [[ "$node_program" == *"redirect"* && "$node_program" == *"manual"* ]] || unknown
    [[ "$node_program" == *"status !== 200"* ]] || unknown
    case "$scenario" in
      readiness-failure) exit 23 ;;
      readiness-hangs)
        sleep 10 &
        child_pid="$!"
        printf '%s\n' "$child_pid" >"$FAKE_HANG_PID_FILE"
        wait "$child_pid"
        exit 0
        ;;
      *) exit 0 ;;
    esac
  fi
  if [[ "$node_program" == *"process.env.UPLOADS_ENABLED"* ]]; then
    # The running app must agree with the profile in compose.env.
    app_uploads=false
    [[ "$scenario" != uploads* ]] || app_uploads=true
    [[ "$scenario" != app-uploads-enabled ]] || app_uploads=true
    [[ "$scenario" != uploads-app-disabled ]] || app_uploads=false
    [[ "$node_program" == *"process.env.UPLOADS_ENABLED !== \"$app_uploads\""* ]] || exit 24
    exit 0
  fi
  unknown
fi

if [[ "$#" == 5 && "$1" == "exec" && "$2" == "-T" && "$3" == "app" && \
  "$4" == "node" && "$5" == "-" ]]; then
  program="$(cat)"
  if [[ "$program" == *"production authenticated smoke passed"* ]]; then
    printf '%s' "$program" >"$FAKE_AUTH_PROGRAM"
    [[ "$phase" == "internal" || "$phase" == "full" ]] || unknown
    [[ "$scenario" != "authenticated-smoke-failure" ]] || exit 25
    exit 0
  fi
  if [[ "$program" == *"production public smoke passed"* ]]; then
    printf '%s' "$program" >"$FAKE_PUBLIC_PROGRAM"
    [[ "$phase" != "internal" ]] || unknown
    [[ "$scenario" != "public-origin-failure" ]] || exit 26
    exit 0
  fi
  unknown
fi

if [[ "$#" == 6 && "$1" == "exec" && "$2" == "-T" && "$3" == "postgres" && \
  "$4" == "sh" && "$5" == "-ceu" ]]; then
  psql_program="$6"
  for required in \
    'exec psql' \
    '--no-psqlrc' \
    '--tuples-only' \
    '--no-align' \
    'ON_ERROR_STOP=1' \
    'show fsync;' \
    'show synchronous_commit;' \
    'show full_page_writes;'; do
    [[ "$psql_program" == *"$required"* ]] || unknown
  done
  if [[ "$scenario" == "durability-drift" ]]; then
    printf '%s\n' on off on
  else
    printf '%s\n' on on on
  fi
  exit 0
fi

unknown
EOF
chmod 0755 "$work/bin/docker"

fail() {
  echo "FAIL: $*" >&2
  exit 1
}

[[ -f "$smoke" ]] || fail "smoke-production.sh is missing"

run_scenario() {
  local scenario="$1"
  local phase="${2:-full}"
  local startup_wait="${3:-1}"

  : >"$work/docker.log"
  : >"$work/hang.pid"
  : >"$work/stdout"
  : >"$work/stderr"
  : >"$work/auth-program.mjs"
  : >"$work/public-program.mjs"

  PATH="$work/bin:/usr/bin:/bin" \
    COMPOSE_ENV_FILE="$compose_env" \
    COMPOSE_FILE_PATH="$compose_file" \
    COMPOSE_PROFILES="${ambient_profiles-operations}" \
    EXPECTED_COMPOSE_ENV="$compose_env" \
    EXPECTED_COMPOSE_FILE="$compose_file" \
    FAKE_DOCKER_LOG="$work/docker.log" \
    FAKE_HANG_PID_FILE="$work/hang.pid" \
    FAKE_AUTH_PROGRAM="$work/auth-program.mjs" \
    FAKE_PUBLIC_PROGRAM="$work/public-program.mjs" \
    FAKE_SMOKE_PHASE="$phase" \
    FAKE_SCENARIO="$scenario" \
    bash "$smoke" --phase "$phase" --startup-wait "$startup_wait" >"$work/stdout" 2>"$work/stderr"
}

if ! run_scenario success full 2; then
  cat "$work/stderr" >&2
  fail "shuffled healthy pilot was rejected"
fi
[[ "$(cat "$work/stdout")" == "production smoke passed" ]] || {
  fail "success stdout must be exactly production smoke passed"
}
[[ ! -s "$work/stderr" ]] || fail "successful smoke wrote diagnostics"
grep -Fq $'config\t--services' "$work/docker.log" || fail "pilot inventory was not checked"
grep -Fq $'ps\t--all\t--format\t{{.Service}}|{{.State}}|{{.Health}}|' "$work/docker.log" \
  || fail "running services and their health were not checked"
! grep -Fq $'	ip	-4	route	get	' "$work/docker.log" \
  || fail "smoke must not probe the retired legacy runner route"
grep -Fq '/health/ready' "$work/docker.log" || fail "readiness endpoint was not checked inside app"
grep -Fq 'process.env.UPLOADS_ENABLED' "$work/docker.log" || fail "pilot upload flag was not checked"
for required in \
  'drizzle.__drizzle_migrations' \
  'provider_policy' \
  'achievement' \
  'module_project_template' \
  '/api/auth/get-session' \
  '/api/files' \
  'UPLOADS_DISABLED' \
  '/api/code/run' \
  'codestead-production-smoke' \
  'makeSignature' \
  'pg_advisory_lock' \
  'pg_advisory_unlock' \
  'cleanupSyntheticFixtures' \
  'Production smoke learner' \
  'production-smoke-%@invalid.example' \
  'DELETE FROM runner_job' \
  'DELETE FROM code_submission'; do
  grep -Fq "$required" "$work/auth-program.mjs" || fail "authenticated smoke omitted: $required"
done
if grep -Fq '.catch(() => undefined)' "$work/auth-program.mjs"; then
  fail "authenticated smoke suppresses a cleanup or shutdown failure"
fi
lock_line="$(grep -n -m1 'pg_advisory_lock' "$work/auth-program.mjs" | cut -d: -f1)"
cleanup_line="$(grep -n -m1 'await cleanupSyntheticFixtures' "$work/auth-program.mjs" | cut -d: -f1)"
insert_line="$(grep -n -m1 'INSERT INTO' "$work/auth-program.mjs" | cut -d: -f1)"
[[ -n "$lock_line" && -n "$cleanup_line" && -n "$insert_line" ]] || {
  fail "authenticated smoke does not expose a deterministic fixture lifecycle"
}
(( lock_line < cleanup_line && cleanup_line < insert_line )) || {
  fail "stale fixture reconciliation does not run under the advisory lock before insertion"
}
for required in \
  'process.env.APP_URL' \
  'https:' \
  'strict-transport-security' \
  'content-security-policy' \
  'x-content-type-options' \
  'x-frame-options' \
  'referrer-policy' \
  'permissions-policy'; do
  grep -Fq "$required" "$work/public-program.mjs" || fail "public smoke omitted: $required"
done
[[ "$(grep -Fc $'exec\t-T\tpostgres' "$work/docker.log")" == "1" ]] || {
  fail "durability settings must use one PostgreSQL exec"
}
for setting in 'show fsync;' 'show synchronous_commit;' 'show full_page_writes;'; do
  grep -Fq "$setting" "$work/docker.log" || fail "missing durability query: $setting"
done
node "$repo_root/infra/tests/smoke-fixture-lifecycle.test.mjs" "$work/auth-program.mjs" || \
  fail "authenticated fixture lifecycle failed executable stale/cleanup testing"
echo "ok - shuffled healthy pilot"

expect_failure() {
  local scenario="$1"
  local label="$2"
  local phase="${3:-full}"
  local startup_wait="${4:-1}"

  if run_scenario "$scenario" "$phase" "$startup_wait"; then
    fail "$label was accepted"
  fi
  if grep -Fxq 'production smoke passed' "$work/stdout"; then
    fail "$label printed the success marker"
  fi
  echo "ok - $label"
}

expect_failure missing-file-erasure "missing file-erasure-worker"
expect_failure stopped-file-erasure "stopped file-erasure-worker"
expect_failure missing-reward "missing reward-worker"
expect_failure stopped-reward "stopped reward-worker"
expect_failure forbidden-clamav "forbidden clamav service"
expect_failure forbidden-scan-worker "forbidden scan-worker service"
expect_failure stopped-clamav "stopped clamav container"
expect_failure stopped-scan-worker "stopped scan-worker container"
expect_failure stopped-extra "arbitrary stopped extra container"
expect_failure running-extra "arbitrary running extra container"
expect_failure stopped-tunnel "stopped tunnel"
expect_failure app-uploads-enabled "app with uploads on but no uploads profile"
expect_failure uploads-app-disabled "uploads profile with uploads off in the app"
expect_failure uploads-scanner-unhealthy "unhealthy virus scanner"
expect_failure uploads-scan-worker-unhealthy "unhealthy scan worker"
expect_failure piston-stopped "stopped piston"
expect_failure piston-restarting "restarting piston"
expect_failure piston-container-missing "configured piston without a container"
expect_failure unconfigured-piston "running piston that compose.env does not configure"
expect_failure tunnel-exposed-early "running tunnel during the internal phase" internal
expect_failure readiness-failure "failed app readiness"
expect_failure durability-drift "PostgreSQL durability drift"
expect_failure tunnel-unhealthy "unhealthy cloudflared"
expect_failure worker-unhealthy "unhealthy worker heartbeat"
expect_failure worker-starting "worker without a successful cycle"
expect_failure worker-missing-health "missing worker heartbeat"
expect_failure worker-extra-health "unexpected worker heartbeat"
expect_failure retired-runner-gateway "retired legacy runner gateway in the pilot inventory"
expect_failure authenticated-smoke-failure "failed authenticated application smoke" internal
expect_failure public-origin-failure "wrong public origin or headers" public

if ! run_scenario success internal 2; then
  cat "$work/stderr" >&2
  fail "internal phase rejected a healthy stack with the tunnel stopped"
fi
[[ -s "$work/auth-program.mjs" && ! -s "$work/public-program.mjs" ]] || {
  fail "internal phase did not isolate authenticated checks from public exposure"
}

if ! run_scenario success public 2; then
  cat "$work/stderr" >&2
  fail "public phase rejected a healthy tunnel"
fi
[[ ! -s "$work/auth-program.mjs" && -s "$work/public-program.mjs" ]] || {
  fail "public phase reran internal state-mutating checks"
}

# compose.env may select the reviewed profile sets. They must pass in every
# phase, whatever COMPOSE_PROFILES the caller has in its own environment.
for profiles in piston uploads uploads,piston; do
  for phase in internal public full probe; do
    for ambient_profiles in '' operations; do
      if ! run_scenario "$profiles" "$phase" 2; then
        cat "$work/stderr" >&2
        fail "the $profiles profile was rejected in the $phase phase"
      fi
    done
  done
  unset ambient_profiles
  echo "ok - $profiles profile"
done
for phase in full probe; do
  run_scenario one-off-job "$phase" 2 || fail "a running one-off operations job failed the $phase phase"
done
echo "ok - one-off operations job"

# The probe runs on the live site once a minute, so it must stay read-only and
# cheap: no test user, no upload, no learner code.
run_scenario success probe 2 || { cat "$work/stderr" >&2; fail "probe phase rejected a healthy stack"; }
[[ "$(cat "$work/stdout")" == "production smoke passed" ]] || fail "probe stdout must be exactly production smoke passed"
[[ ! -s "$work/auth-program.mjs" && -s "$work/public-program.mjs" ]] || {
  fail "probe phase must run the public check and skip the authenticated one"
}
grep -Fq '/health/ready' "$work/docker.log" || fail "probe phase skipped the readiness endpoint"
if grep -Eiq 'insert|delete|update ' "$work/docker.log"; then fail "probe phase writes to the database"; fi
(( $(wc -l <"$work/docker.log") <= 6 )) || fail "probe phase makes too many Docker calls: $(wc -l <"$work/docker.log")"
for scenario in missing-reward stopped-reward stopped-extra stopped-tunnel tunnel-unhealthy readiness-failure \
  worker-unhealthy piston-stopped app-uploads-enabled public-origin-failure; do
  expect_failure "$scenario" "probe phase: $scenario" probe
done
# Loading virus signatures takes minutes. That must not take the site down.
run_scenario uploads-scanner-unhealthy probe 2 || fail "probe phase took the site down for a loading virus scanner"

started="$SECONDS"
expect_failure readiness-hangs "hanging app readiness" full 2
elapsed="$((SECONDS - started))"
(( elapsed <= 4 )) || fail "hanging readiness exceeded the startup deadline: ${elapsed}s"
hang_pid="$(cat "$work/hang.pid")"
[[ "$hang_pid" =~ ^[1-9][0-9]*$ ]] || fail "hanging readiness did not record its descendant PID"
for _ in {1..20}; do
  kill -0 "$hang_pid" 2>/dev/null || break
  sleep 0.1
done
if kill -0 "$hang_pid" 2>/dev/null; then
  kill -KILL "$hang_pid" 2>/dev/null || true
  fail "hanging readiness descendant survived the startup deadline: PID $hang_pid"
fi

if PATH="$work/bin:/usr/bin:/bin" bash "$smoke" --startup-wait invalid >/dev/null 2>&1; then
  fail "non-numeric startup wait was accepted"
fi
if PATH="$work/bin:/usr/bin:/bin" bash "$smoke" --phase invalid >/dev/null 2>&1; then
  fail "unknown smoke phase was accepted"
fi

echo "smoke-production-tests-ok"
