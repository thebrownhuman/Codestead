#!/usr/bin/env bash
# Switches the runner's own Docker daemon to the containerd image store, the
# store production uses. Image digests and OCI exports depend on it.
#
# This replaces docker/setup-docker-action, which downloads a whole Docker
# release, starts a second daemon and first reads a release list from
# raw.githubusercontent.com. GitHub's runners already ship a current Docker, so
# only its image store setting has to change and nothing is downloaded.
set -Eeuo pipefail

daemon_config="${DOCKER_DAEMON_CONFIG:-/etc/docker/daemon.json}"
next_config="$(mktemp)"
trap 'rm -f -- "$next_config"' EXIT

if sudo test -s "$daemon_config"; then
  # A malformed file stops here instead of silently losing the runner's settings.
  sudo cat "$daemon_config" | jq '.features["containerd-snapshotter"] = true' > "$next_config"
else
  jq -n '{features: {"containerd-snapshotter": true}}' > "$next_config"
fi
sudo install -D -m 0644 "$next_config" "$daemon_config"
sudo systemctl restart docker

driver_status="$(docker info --format '{{json .DriverStatus}}')"
[[ "$driver_status" == *io.containerd.snapshotter.v1* ]] || {
  echo "use-containerd-image-store: Docker still reports ${driver_status}" >&2
  exit 1
}
docker version --format 'Docker {{.Server.Version}} with the containerd image store'
