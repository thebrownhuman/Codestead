#!/usr/bin/env bash
# Installs the reviewed Docker Compose plugin for the production topology check.
#
# This replaces docker/setup-compose-action, which first downloads a list of
# releases from raw.githubusercontent.com and fails the job when that server is
# busy ("503 Backend.max_conn reached"). The binary is fetched directly from
# the release, with retries, and must match the SHA-256 pinned below before it
# is installed. The pin equals the release's own
# docker-compose-linux-x86_64.sha256 file.
set -Eeuo pipefail

readonly COMPOSE_VERSION="5.3.1"
readonly COMPOSE_SHA256="f9ebc6ebdb19d769b793c245a736caaeb198c62587f13b25c660c13b4987f959"
readonly COMPOSE_URL="https://github.com/docker/compose/releases/download/v${COMPOSE_VERSION}/docker-compose-linux-x86_64"

[[ "$(uname -s)" == Linux && "$(uname -m)" == x86_64 ]] || {
  echo "install-docker-compose: only linux/amd64 runners are reviewed" >&2
  exit 1
}
: "${RUNNER_TEMP:?RUNNER_TEMP is required}"

work="$(mktemp -d "$RUNNER_TEMP/compose-install.XXXXXX")"
trap 'rm -rf -- "$work"' EXIT
plugin_dir="${DOCKER_CONFIG:-$HOME/.docker}/cli-plugins"

curl --fail --silent --show-error --location --proto '=https' --tlsv1.2 \
  --retry 5 --retry-all-errors --retry-delay 3 --max-time 300 \
  --output "$work/docker-compose" "$COMPOSE_URL"
printf '%s  %s\n' "$COMPOSE_SHA256" "$work/docker-compose" | sha256sum --check --strict --quiet

mkdir -p "$plugin_dir"
install -m 0755 "$work/docker-compose" "$plugin_dir/docker-compose"
installed_version="$(docker compose version --short)"
[[ "${installed_version#v}" == "$COMPOSE_VERSION" ]] || {
  echo "install-docker-compose: Docker does not report Compose ${COMPOSE_VERSION}" >&2
  exit 1
}
