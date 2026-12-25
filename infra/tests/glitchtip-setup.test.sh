#!/usr/bin/env bash
# Stubbed test for infra/observability/glitchtip/setup-glitchtip.sh: no Docker,
# no root, no network. Proves secrets are generated once with tight modes and
# never printed, the dry run changes nothing, and compose is only ever driven
# for the isolated `glitchtip` project.
set -Eeuo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
script="$repo_root/infra/observability/glitchtip/setup-glitchtip.sh"
compose_file="$repo_root/infra/observability/glitchtip/compose.yaml"

fail() {
  echo "FAIL: $*" >&2
  exit 1
}

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

docker_log="$work/docker.log"
cat >"$work/docker" <<STUB
#!/usr/bin/env bash
printf '%s\n' "\$*" >>"$docker_log"
if [[ "\$1 \$2" == "volume ls" ]]; then
  [[ ! -e "$work/docker-down" ]] || exit 1
  [[ ! -e "$work/volumes" ]] || cat "$work/volumes"
fi
exit 0
STUB
chmod +x "$work/docker"

export DOCKER_BIN="$work/docker"
export GLITCHTIP_SKIP_ROOT_CHECK=1
export GLITCHTIP_ETC_DIR="$work/etc-glitchtip"
compose_env="$GLITCHTIP_ETC_DIR/compose.env"

# --- the public host has no default and is validated ---------------------------

unset GLITCHTIP_PUBLIC_HOST GLITCHTIP_DOMAIN GLITCHTIP_ALLOWED_HOSTS
if missing_output="$(bash "$script" --dry-run 2>&1)"; then
  fail "script ran without GLITCHTIP_PUBLIC_HOST"
fi
grep -qF "GLITCHTIP_PUBLIC_HOST" <<<"$missing_output" || fail "missing-host error does not name GLITCHTIP_PUBLIC_HOST"
for bad_host in "https://errors.example.test" "errors.example.test/path" "localhost" "-bad.example.test" "errors example.test"; do
  if GLITCHTIP_PUBLIC_HOST="$bad_host" bash "$script" --dry-run >/dev/null 2>&1; then
    fail "script accepted an invalid public host: $bad_host"
  fi
done
[[ ! -e "$GLITCHTIP_ETC_DIR" ]] || fail "a rejected run created $GLITCHTIP_ETC_DIR"
export GLITCHTIP_PUBLIC_HOST=errors.example.test

# --- unknown arguments are rejected ------------------------------------------

if bash "$script" --bogus >/dev/null 2>&1; then
  fail "script accepted an unknown argument"
fi

# --- dry run creates nothing and calls no docker ------------------------------

dry_output="$(bash "$script" --dry-run 2>&1)" || fail "dry run failed:
$dry_output"
[[ ! -e "$GLITCHTIP_ETC_DIR" ]] || fail "dry run created $GLITCHTIP_ETC_DIR"
[[ ! -e "$docker_log" ]] || fail "dry run invoked docker"
grep -qF "dry-run: $DOCKER_BIN compose --project-name glitchtip --file $compose_file --env-file $compose_env up --detach --wait" <<<"$dry_output" \
  || fail "dry run did not show the compose up it would run"
grep -qF "contents not shown" <<<"$dry_output" || fail "dry run did not announce secret creation"
grep -qF "dry-run: write $compose_env" <<<"$dry_output" || fail "dry run did not show the compose env it would write"

# --- real run (stubbed docker) --------------------------------------------------

first_output="$(bash "$script" 2>&1)" || fail "first run failed:
$first_output"

[[ "$(stat -c %a "$GLITCHTIP_ETC_DIR")" == "700" ]] || fail "etc dir is not 0700"
[[ "$(stat -c %a "$GLITCHTIP_ETC_DIR/glitchtip.env")" == "600" ]] || fail "env file is not 0600"
[[ "$(stat -c %a "$GLITCHTIP_ETC_DIR/postgres_password")" == "644" ]] || fail "password file mode unexpected"

password="$(cat "$GLITCHTIP_ETC_DIR/postgres_password")"
secret_key="$(sed -n 's/^SECRET_KEY=//p' "$GLITCHTIP_ETC_DIR/glitchtip.env")"
((${#password} >= 40)) || fail "database password is too short"
((${#secret_key} >= 50)) || fail "SECRET_KEY is too short"
grep -qxF "DATABASE_URL=postgres://glitchtip:$password@postgres:5432/glitchtip" "$GLITCHTIP_ETC_DIR/glitchtip.env" \
  || fail "DATABASE_URL does not use the generated password"
if grep -qF "$password" <<<"$first_output" || grep -qF "$secret_key" <<<"$first_output"; then
  fail "a secret was printed"
fi

grep -qE "createsuperuser" <<<"$first_output" || fail "next steps omit createsuperuser"
grep -qF "service: http://localhost:8210" <<<"$first_output" || fail "next steps omit the ingress line"
grep -qF "hostname: errors.example.test" <<<"$first_output" || fail "ingress line does not use GLITCHTIP_PUBLIC_HOST"
grep -qF -- "--env-file $compose_env exec web ./manage.py createsuperuser" <<<"$first_output" \
  || fail "next steps omit the compose env file, so compose cannot interpolate the domain"

# Non-secret interpolation values for every later compose command.
[[ "$(stat -c %a "$compose_env")" == "600" ]] || fail "compose env file is not 0600"
grep -qxF "GLITCHTIP_DOMAIN=https://errors.example.test" "$compose_env" || fail "compose env lacks GLITCHTIP_DOMAIN"
grep -qxF "GLITCHTIP_ALLOWED_HOSTS=errors.example.test,glitchtip-web,127.0.0.1,localhost" "$compose_env" \
  || fail "compose env lacks the default GLITCHTIP_ALLOWED_HOSTS"
grep -qxF "GLITCHTIP_HOST_PORT=8210" "$compose_env" || fail "compose env lacks GLITCHTIP_HOST_PORT"
grep -qF "@glitchtip-web:8000/" <<<"$first_output" || fail "next steps omit the internal DSN host"

# Every docker call targets only the glitchtip project and its compose file.
while IFS= read -r call; do
  [[ "$call" == "compose --project-name glitchtip --file $compose_file --env-file $compose_env "* ]] \
    || fail "unexpected docker call: $call"
done <"$docker_log"
grep -qE "^compose .* up --detach --wait" "$docker_log" || fail "compose up was not run"

# --- second run keeps existing secrets -----------------------------------------

second_output="$(bash "$script" 2>&1)" || fail "second run failed:
$second_output"
[[ "$(cat "$GLITCHTIP_ETC_DIR/postgres_password")" == "$password" ]] || fail "password was regenerated"
grep -qF "not regenerating" <<<"$second_output" || fail "second run did not keep secrets"

# --- an explicit allowed-hosts list and a changed host are written through -------

GLITCHTIP_PUBLIC_HOST=errors2.example.test GLITCHTIP_ALLOWED_HOSTS=errors2.example.test,glitchtip-web \
  bash "$script" >/dev/null 2>&1 || fail "run with explicit allowed hosts failed"
grep -qxF "GLITCHTIP_DOMAIN=https://errors2.example.test" "$compose_env" || fail "compose env kept a stale domain"
grep -qxF "GLITCHTIP_ALLOWED_HOSTS=errors2.example.test,glitchtip-web" "$compose_env" \
  || fail "compose env ignored GLITCHTIP_ALLOWED_HOSTS"

# --- an interrupted first run is recovered by the next one -------------------------

# Interrupt a first run at its Nth rename (a failing `mv` stands in for Ctrl+C or
# a full disk), then prove that the next run completes with one matching pair.
mkdir "$work/bin"
real_mv="$(command -v mv)"
cat >"$work/bin/mv" <<STUB
#!/usr/bin/env bash
count=\$((\$(cat "$work/mv-count") + 1))
echo "\$count" >"$work/mv-count"
[[ "\$count" != "\$FAIL_AT_RENAME" ]] || exit 1
exec "$real_mv" "\$@"
STUB
chmod +x "$work/bin/mv"

assert_complete_pair() {
  local dir="$1" label="$2" recovered
  recovered="$(cat "$dir/postgres_password")"
  ((${#recovered} >= 40)) || fail "$label: password file is incomplete"
  grep -qxF "DATABASE_URL=postgres://glitchtip:$recovered@postgres:5432/glitchtip" "$dir/glitchtip.env" \
    || fail "$label: DATABASE_URL does not match the password file"
  grep -qE '^SECRET_KEY=.{50,}$' "$dir/glitchtip.env" || fail "$label: SECRET_KEY is missing"
  [[ "$(stat -c %a "$dir/glitchtip.env")" == "600" ]] || fail "$label: env file is not 0600"
  [[ "$(stat -c %a "$dir/postgres_password")" == "644" ]] || fail "$label: password file mode unexpected"
  [[ -z "$(find "$dir" -name '*.tmp')" ]] || fail "$label: a temporary secret file was left behind"
}

for rename in 1 2; do
  interrupted_dir="$work/etc-interrupted-$rename"
  echo 0 >"$work/mv-count"
  if FAIL_AT_RENAME="$rename" PATH="$work/bin:$PATH" GLITCHTIP_ETC_DIR="$interrupted_dir" \
    bash "$script" >/dev/null 2>&1; then
    fail "run interrupted at rename $rename reported success"
  fi
  [[ "$(cat "$work/mv-count")" == "$rename" ]] || fail "first run did not reach rename $rename"
  interrupted_key="$(sed -n 's/^SECRET_KEY=//p' "$interrupted_dir/glitchtip.env" 2>/dev/null || true)"
  recovery_output="$(GLITCHTIP_ETC_DIR="$interrupted_dir" bash "$script" 2>&1)" \
    || fail "run after an interruption at rename $rename failed:
$recovery_output"
  assert_complete_pair "$interrupted_dir" "rename $rename"
  if grep -qF "$(cat "$interrupted_dir/postgres_password")" <<<"$recovery_output"; then
    fail "recovery printed the password"
  fi
  if [[ -n "$interrupted_key" ]]; then
    grep -qxF "SECRET_KEY=$interrupted_key" "$interrupted_dir/glitchtip.env" \
      || fail "recovery replaced a SECRET_KEY that was already in place"
  fi
done

# --- a lost password file is restored from the env file, never regenerated ---------

env_before="$(cat "$GLITCHTIP_ETC_DIR/glitchtip.env")"
rm "$GLITCHTIP_ETC_DIR/postgres_password"
dry_restore="$(bash "$script" --dry-run 2>&1)" || fail "dry run with a missing password file failed"
[[ ! -e "$GLITCHTIP_ETC_DIR/postgres_password" ]] || fail "dry run restored the password file"
if grep -qF "$password" <<<"$dry_restore"; then fail "dry run printed the password"; fi
bash "$script" >/dev/null 2>&1 || fail "run with a missing password file failed"
[[ "$(cat "$GLITCHTIP_ETC_DIR/postgres_password")" == "$password" ]] || fail "restored password differs"
[[ "$(cat "$GLITCHTIP_ETC_DIR/glitchtip.env")" == "$env_before" ]] || fail "restoring the password changed the env file"

# An env file without a usable DATABASE_URL cannot restore it; nothing is guessed.
rm "$GLITCHTIP_ETC_DIR/postgres_password"
printf 'SECRET_KEY=owner-edited\n' >"$GLITCHTIP_ETC_DIR/glitchtip.env"
if bash "$script" >/dev/null 2>&1; then
  fail "script accepted an env file without a database password"
fi
[[ "$(cat "$GLITCHTIP_ETC_DIR/glitchtip.env")" == "SECRET_KEY=owner-edited" ]] || fail "a refused run changed the env file"

# --- a password without its env file, as older versions of the script left it ------

# GlitchTip never started: nothing has used a SECRET_KEY yet, so one is generated.
old_dir="$work/etc-old-interrupted"
seed_password_only() {
  rm -rf "$old_dir"
  mkdir -m 0700 "$old_dir"
  printf '%s' "$password" >"$old_dir/postgres_password"
  chmod 0644 "$old_dir/postgres_password"
}
seed_password_only
echo glitchtip_postgres-data-copy >"$work/volumes"
GLITCHTIP_ETC_DIR="$old_dir" bash "$script" >/dev/null 2>&1 || fail "a first run interrupted under the old order was not completed"
assert_complete_pair "$old_dir" "old order"
[[ "$(cat "$old_dir/postgres_password")" == "$password" ]] || fail "completing the old order replaced the password"

# An empty file left by an interrupted write is not a secret worth keeping.
rm -rf "$old_dir"
mkdir -m 0700 "$old_dir"
: >"$old_dir/postgres_password"
GLITCHTIP_ETC_DIR="$old_dir" bash "$script" >/dev/null 2>&1 || fail "an empty password file blocked the next run"
assert_complete_pair "$old_dir" "empty password file"

# The database volume exists, or Docker cannot say: the setup may be complete.
for evidence in volumes docker-down; do
  seed_password_only
  echo glitchtip_postgres-data >"$work/$evidence"
  if GLITCHTIP_ETC_DIR="$old_dir" bash "$script" >/dev/null 2>&1; then
    fail "script generated a SECRET_KEY for a setup that may have started ($evidence)"
  fi
  [[ ! -e "$old_dir/glitchtip.env" ]] || fail "a refused run created an env file ($evidence)"
  rm "$work/$evidence"
done

# --- a completed setup that lost its env file is refused ----------------------------

rm "$GLITCHTIP_ETC_DIR/glitchtip.env"
printf '%s' "$password" >"$GLITCHTIP_ETC_DIR/postgres_password"
if bash "$script" >/dev/null 2>&1; then
  fail "script accepted a password file without its env file"
fi
[[ "$(cat "$GLITCHTIP_ETC_DIR/postgres_password")" == "$password" ]] || fail "a refused run changed the password"
[[ ! -e "$GLITCHTIP_ETC_DIR/glitchtip.env" ]] || fail "a refused run created an env file"

# --- compose file stays isolated ---------------------------------------------------

grep -qE '^name: glitchtip$' "$compose_file" || fail "compose project name is not glitchtip"
# No deployment-specific public domain is baked in: it must come from the environment.
grep -qF 'GLITCHTIP_DOMAIN: ${GLITCHTIP_DOMAIN:?' "$compose_file" || fail "GLITCHTIP_DOMAIN must be required, with no default"
grep -qF 'CSRF_TRUSTED_ORIGINS: ${GLITCHTIP_DOMAIN:?' "$compose_file" || fail "CSRF_TRUSTED_ORIGINS must be required, with no default"
grep -qF 'ALLOWED_HOSTS: ${GLITCHTIP_ALLOWED_HOSTS:?' "$compose_file" || fail "ALLOWED_HOSTS must be required, with no default"
if grep -nE 'shivanshmishra' "$compose_file" "$script"; then
  fail "a personal public domain is hard-coded"
fi
grep -qE '"127\.0\.0\.1:\$\{GLITCHTIP_HOST_PORT:-8210\}:8000"' "$compose_file" \
  || fail "web is not bound to loopback only"
if grep -qE 'external: *true|network_mode|privileged|/var/run/docker.sock' "$compose_file"; then
  fail "compose file reaches outside its own stack"
fi
grep -qE '^  glitchtip-ingest:$' "$compose_file" || fail "ingest network is missing"
grep -qE 'internal: true' < <(grep -A2 -E '^  glitchtip-ingest:$' "$compose_file") || fail "ingest network must be internal"
image_count="$(grep -cE '^\s*image: ' "$compose_file")"
pinned_count="$(grep -cE '^\s*image: [^ ]+@sha256:[0-9a-f]{64}$' "$compose_file")"
[[ "$image_count" == "$pinned_count" ]] || fail "every image must be pinned by digest"

echo "glitchtip setup test: PASS"
