#!/usr/bin/env bash
# Installs the OS packages Playwright needs for the given browsers.
#
# An Ubuntu mirror can serve packages at a few kB/s without ever failing, which
# no apt timeout catches. Each attempt is therefore bounded, and a retry leaves
# the Azure mirror for the primary archive. Packages that finished downloading
# stay in apt's archive directory, so a retry only fetches the rest.
set -Eeuo pipefail

if (( $# == 0 )); then
  echo "usage: install-playwright-deps.sh <browser>..." >&2
  exit 64
fi

readonly attempts=3
readonly attempt_seconds="${PLAYWRIGHT_DEPS_ATTEMPT_SECONDS:-180}"
readonly mirror_list="${APT_MIRROR_LIST:-/etc/apt/apt-mirrors.txt}"

for (( attempt = 1; attempt <= attempts; attempt++ )); do
  # Root owns the whole process group, so the timeout can stop apt itself.
  if sudo env "PATH=$PATH" timeout --kill-after=15 "$attempt_seconds" \
    node node_modules/playwright/cli.js install-deps "$@"; then
    exit 0
  fi
  echo "Installing Playwright OS packages failed or took over ${attempt_seconds}s (attempt $attempt of $attempts)." >&2
  if (( attempt < attempts )); then
    if [[ -f "$mirror_list" ]]; then
      sudo sed -i 's/azure\.archive\.ubuntu\.com/archive.ubuntu.com/g' "$mirror_list"
    fi
    sudo dpkg --configure -a
  fi
done
exit 1
