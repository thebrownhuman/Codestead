#!/usr/bin/env bash
# One-command GlitchTip bring-up on the homelab NUC. Run as root:
#
#   sudo GLITCHTIP_PUBLIC_HOST=errors.example.com \
#     bash infra/observability/glitchtip/setup-glitchtip.sh [--dry-run]
#
# GLITCHTIP_PUBLIC_HOST (required, no default) is the hostname the tunnel
# serves GlitchTip on; GLITCHTIP_DOMAIN and CSRF_TRUSTED_ORIGINS become
# https://<host>. GLITCHTIP_ALLOWED_HOSTS defaults to that host plus the
# internal names. The values are written to /etc/glitchtip/compose.env, which
# every compose command for this project must pass with --env-file.
#
# Idempotent. Creates /etc/glitchtip (root 0700) with generated secrets the
# first time (never printed, never overwritten), starts the isolated
# `glitchtip` compose project (migrations run as a one-shot service before web
# and worker start), waits until web is healthy, then prints the owner's next
# steps. It never touches other containers, networks, volumes, the Docker
# engine, port 80, or /etc/cloudflared.
set -Eeuo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
compose_file="${GLITCHTIP_COMPOSE_FILE:-$script_dir/compose.yaml}"
etc_dir="${GLITCHTIP_ETC_DIR:-/etc/glitchtip}"
docker_bin="${DOCKER_BIN:-docker}"
host_port="${GLITCHTIP_HOST_PORT:-8210}"
public_host="${GLITCHTIP_PUBLIC_HOST:-}"
health_timeout_seconds="${GLITCHTIP_HEALTH_TIMEOUT_SECONDS:-300}"
dry_run=false

usage() {
  echo "usage: sudo GLITCHTIP_PUBLIC_HOST=errors.example.com bash $0 [--dry-run]" >&2
}

for argument in "$@"; do
  case "$argument" in
    --dry-run) dry_run=true ;;
    -h | --help) usage; exit 0 ;;
    *) usage; exit 2 ;;
  esac
done

log() { printf '[glitchtip] %s\n' "$*"; }
die() { printf '[glitchtip] ERROR: %s\n' "$*" >&2; exit 1; }

run() {
  if "$dry_run"; then
    printf '[glitchtip] dry-run: %s\n' "$*"
  else
    "$@"
  fi
}

compose_env="$etc_dir/compose.env"

compose() {
  run "$docker_bin" compose --project-name glitchtip --file "$compose_file" --env-file "$compose_env" "$@"
}

if [[ "${GLITCHTIP_SKIP_ROOT_CHECK:-}" != "1" && "$(id -u)" -ne 0 ]]; then
  die "run with sudo: it writes root-only secrets under $etc_dir"
fi
[[ -f "$compose_file" ]] || die "compose file not found: $compose_file"
[[ "$host_port" =~ ^[0-9]+$ ]] || die "GLITCHTIP_HOST_PORT must be numeric"
[[ -n "$public_host" ]] \
  || die "set GLITCHTIP_PUBLIC_HOST to GlitchTip's public hostname (for example errors.example.com); there is no default"
host_label='[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?'
[[ "$public_host" =~ ^${host_label}(\.${host_label})+$ ]] \
  || die "GLITCHTIP_PUBLIC_HOST must be a bare hostname such as errors.example.com (no scheme, port or path)"
allowed_hosts="${GLITCHTIP_ALLOWED_HOSTS:-$public_host,glitchtip-web,127.0.0.1,localhost}"
[[ "$allowed_hosts" =~ ^[A-Za-z0-9.,*:-]+$ ]] \
  || die "GLITCHTIP_ALLOWED_HOSTS must be a comma-separated list of hostnames"

# Random, URL-safe secret material; read from the kernel CSPRNG only.
random_secret() {
  head -c "$1" /dev/urandom | base64 | tr -d '\n=+/' | cut -c1-"$2"
}

write_secret_file() {
  local path="$1" mode="$2" content="$3"
  if "$dry_run"; then
    printf '[glitchtip] dry-run: would create %s (mode %s, contents not shown)\n' "$path" "$mode"
    return
  fi
  # Written beside the target and renamed, so the final name never holds a
  # partial secret or the wrong mode, wherever the run is interrupted.
  (umask 077 && printf '%s' "$content" >"$path.tmp")
  chmod "$mode" "$path.tmp"
  sync "$path.tmp"
  mv -f "$path.tmp" "$path"
}

# --- secrets -----------------------------------------------------------------

if [[ -d "$etc_dir" ]]; then
  log "$etc_dir exists; keeping its secrets"
else
  run install -d -m 0700 "$etc_dir"
fi
run chmod 0700 "$etc_dir"

password_file="$etc_dir/postgres_password"
env_file="$etc_dir/glitchtip.env"
postgres_volume=glitchtip_postgres-data

# The directory is root 0700, so the password file itself may be 0644:
# the postgres entrypoint reads the bind-mounted secret as uid 999.
write_password_file() { write_secret_file "$password_file" 0644 "$1"; }

write_env_file() {
  local secret_key
  secret_key="$(random_secret 96 64)"
  write_secret_file "$env_file" 0600 "SECRET_KEY=$secret_key
DATABASE_URL=postgres://glitchtip:$1@postgres:5432/glitchtip
"
}

# True only when no earlier run got as far as starting GlitchTip: $compose_env is
# written before the start, and the first start creates the database volume.
never_started() {
  local volumes
  [[ ! -e "$compose_env" ]] || return 1
  volumes="$("$docker_bin" volume ls --quiet --filter "name=$postgres_volume")" || return 1
  ! grep -qxF "$postgres_volume" <<<"$volumes"
}

# The two files cannot be renamed as one step. The env file is written first
# because it holds both secrets: if a run stops in between, the next one restores
# the password file from it.
if [[ -s "$password_file" && -s "$env_file" ]]; then
  log "secrets already present; not regenerating"
elif [[ -s "$env_file" ]]; then
  db_password="$(sed -nE 's|^DATABASE_URL=postgres://glitchtip:([A-Za-z0-9]+)@postgres:5432/glitchtip$|\1|p' "$env_file")"
  [[ "$db_password" =~ ^[A-Za-z0-9]+$ ]] \
    || die "$password_file is missing and $env_file has no generated DATABASE_URL to restore it from. Restore $password_file."
  write_password_file "$db_password"
  unset db_password
  log "restored $password_file from $env_file; no secret was regenerated"
elif [[ -s "$password_file" ]]; then
  # Left by an older version of this script, which wrote the password first.
  never_started \
    || die "$env_file is missing but GlitchTip may already have been started with it; refusing to generate a new SECRET_KEY. Restore $env_file."
  db_password="$(<"$password_file")"
  [[ "$db_password" =~ ^[A-Za-z0-9]+$ ]] || die "$password_file does not hold a generated password; restore or remove it."
  write_env_file "$db_password"
  unset db_password
  log "completed an interrupted first run: kept $password_file and generated $env_file (not shown)"
elif [[ -e "$password_file" || -e "$env_file" ]] && ! never_started; then
  die "$password_file or $env_file is empty but GlitchTip may already have been started; restore both."
else
  db_password="$(random_secret 48 48)"
  write_env_file "$db_password"
  write_password_file "$db_password"
  unset db_password
  log "generated SECRET_KEY and database password in $etc_dir (not shown)"
fi

# --- start -------------------------------------------------------------------

# Non-secret interpolation values, kept so later manual compose commands
# (logs, exec, restarts) resolve the same domain without retyping it.
if "$dry_run"; then
  printf '[glitchtip] dry-run: write %s (GLITCHTIP_DOMAIN=https://%s)\n' "$compose_env" "$public_host"
else
  (umask 077 && printf 'GLITCHTIP_DOMAIN=https://%s\nGLITCHTIP_ALLOWED_HOSTS=%s\nGLITCHTIP_HOST_PORT=%s\n' \
    "$public_host" "$allowed_hosts" "$host_port" >"$compose_env")
  chmod 0600 "$compose_env"
fi
export GLITCHTIP_DOMAIN="https://$public_host" GLITCHTIP_ALLOWED_HOSTS="$allowed_hosts" GLITCHTIP_HOST_PORT="$host_port"
log "pulling pinned images"
compose pull --quiet
log "starting (migrations run first as the one-shot 'migrate' service)"
compose up --detach --wait --wait-timeout "$health_timeout_seconds"

if ! "$dry_run"; then
  # --wait already requires every service healthy; confirm the published
  # loopback port answers too, since that is what cloudflared will use.
  deadline=$((SECONDS + 60))
  until "$docker_bin" compose --project-name glitchtip --file "$compose_file" --env-file "$compose_env" \
      exec -T web python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/_health/', timeout=4)" \
      >/dev/null 2>&1; do
    ((SECONDS < deadline)) || die "web did not become healthy; see: docker compose -p glitchtip --env-file $compose_env logs web"
    sleep 3
  done
fi
log "GlitchTip is healthy on http://127.0.0.1:$host_port"

cat <<EOF

Next steps (owner):

1. Create the first administrator. You will be asked for an email and to type
   your own password (registration is closed, so this is the only way in):

     sudo docker compose -p glitchtip -f $compose_file --env-file $compose_env exec web ./manage.py createsuperuser

2. Open http://localhost:$host_port on the NUC (for example through
   'ssh -L $host_port:localhost:$host_port homelab'), sign in, then:
     a. Create an organization (e.g. "Codestead").
     b. Create a project for the server + workers (platform: Node.js) and a
        second one for the browser (platform: JavaScript).
     c. Open each project's Settings > Client Keys (DSN) and copy the DSN.

3. Put the DSNs in /etc/learncoding/compose.env, replacing the public host with
   the internal one, so reports travel only over the internal
   glitchtip-ingest network (no internet egress):

     SENTRY_DSN=http://<server-key>@glitchtip-web:8000/<server-project-id>
     SENTRY_BROWSER_DSN=http://<browser-key>@glitchtip-web:8000/<browser-project-id>
     SENTRY_RELEASE=<deployed git SHA>

   then redeploy Codestead so the app and workers pick them up. GlitchTip must
   be running first: Codestead joins its glitchtip-ingest network.

4. Optional public UI (needs owner approval before the shared cloudflared is
   touched). The ingress rule to add ABOVE the catch-all in
   /etc/cloudflared/config.yml would be:

     - hostname: $public_host
       service: http://localhost:$host_port
EOF
