#!/usr/bin/bash
set -Eeuo pipefail
umask 077

readonly PATH=/usr/sbin:/usr/bin:/sbin:/bin
export PATH

fail() {
  printf 'FAIL: %s\n' "$*" >&2
  exit 1
}

(( EUID == 0 )) || fail 'runner firewall behavior requires Linux root'
for command_name in ip nft python3 sha256sum; do
  command -v "$command_name" >/dev/null || fail "$command_name is required"
done

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd -P)"
host_policy="$repo_root/infra/runner-vm/host-runner.nft"
guest_policy="$repo_root/infra/runner-vm/guest-runner.nft"
[[ -f "$host_policy" ]] || fail 'host runner policy is missing'
[[ -f "$guest_policy" ]] || fail 'guest runner policy is missing'

namespace="codestead-firewall-$$"
work="$(mktemp -d /tmp/codestead-firewall.XXXXXX)"
cleanup() {
  ip netns del "$namespace" >/dev/null 2>&1 || true
  [[ -d "$work" && ! -L "$work" && "$work" == /tmp/codestead-firewall.* ]] && rm -rf -- "$work"
}
trap cleanup EXIT HUP INT TERM

ip netns add "$namespace"
ip netns exec "$namespace" nft --check --file "$host_policy"
ip netns exec "$namespace" nft --file "$host_policy"
ip netns exec "$namespace" nft --numeric --stateless list table inet codestead_runner >"$work/first.rules"
ip netns exec "$namespace" nft --file "$host_policy"
ip netns exec "$namespace" nft --numeric --stateless list table inet codestead_runner >"$work/second.rules"
cmp -s -- "$work/first.rules" "$work/second.rules" || fail 'repeat apply changed the canonical host policy bytes'

ip netns exec "$namespace" nft --json list table inet codestead_runner >"$work/host.json"
# The recovery evidence compares the live policy rule by rule, so it must accept
# what nft really prints, and the recorded copy its unit tests use must be that.
/usr/bin/python3 -B - "$repo_root" "$work/host.json" <<'PY'
import importlib.util
import json
from pathlib import Path
import sys

root, live = Path(sys.argv[1]), Path(sys.argv[2]).read_bytes()
specification = importlib.util.spec_from_file_location("evidence", root / "infra/ops/recovery-evidence.py")
helper = importlib.util.module_from_spec(specification)
specification.loader.exec_module(helper)
helper.validate_firewall_rules(live)


def rules(raw):
    entries = [entry for entry in json.loads(raw)["nftables"] if "metainfo" not in entry]
    return [
        {kind: {key: item for key, item in value.items() if key != "handle"} for kind, value in entry.items()}
        for entry in entries
    ]


if rules(live) != rules((root / "infra/tests/fixtures/host-runner-ruleset.json").read_bytes()):
    raise SystemExit("infra/tests/fixtures/host-runner-ruleset.json is not the loaded host policy")
PY

ip netns exec "$namespace" nft --check --file "$guest_policy"
ip netns exec "$namespace" nft --file "$guest_policy"
ip netns exec "$namespace" nft --file "$guest_policy"
ip netns exec "$namespace" nft --numeric --stateless list table inet codestead_runner_guest >"$work/guest.rules"
ip netns exec "$namespace" nft --json list table inet codestead_runner_guest >"$work/guest.json"
/usr/bin/python3 -B - "$repo_root" "$work/guest.json" <<'PY'
import importlib.util
from pathlib import Path
import sys

specification = importlib.util.spec_from_file_location(
    "evidence", Path(sys.argv[1]) / "infra/ops/recovery-evidence.py"
)
helper = importlib.util.module_from_spec(specification)
specification.loader.exec_module(helper)
helper.validate_guest_firewall_rules(Path(sys.argv[2]).read_bytes())
PY
grep -Fq 'policy drop' "$work/guest.rules" || fail 'guest input policy is not default-drop'
grep -Fq 'ip saddr 192.168.122.1 tcp dport 4100 accept' "$work/guest.rules" || fail 'guest API does not admit the exact host gateway'
grep -Fq 'ip saddr 172.29.40.2 tcp dport 4100 accept' "$work/guest.rules" || fail 'guest API does not admit the exact runner gateway source'
! grep -Eq 'ip6 .*dport 4100 .*accept' "$work/guest.rules" || fail 'guest policy exposes the API over IPv6'

unit="$repo_root/infra/systemd/learncoding-runner-firewall.service"
[[ -f "$unit" ]] || fail 'host firewall unit is missing'
for directive in \
  'User=root' \
  'Group=root' \
  'UMask=0077' \
  'NoNewPrivileges=true' \
  'CapabilityBoundingSet=CAP_NET_ADMIN' \
  'AmbientCapabilities=CAP_NET_ADMIN' \
  'PrivateDevices=true' \
  'PrivateTmp=true' \
  'ProtectClock=true' \
  'ProtectControlGroups=true' \
  'ProtectHome=true' \
  'ProtectKernelModules=true' \
  'ProtectKernelTunables=true' \
  'ProtectSystem=strict' \
  'RestrictAddressFamilies=AF_NETLINK AF_UNIX' \
  'RestrictNamespaces=true' \
  'RestrictRealtime=true' \
  'RestrictSUIDSGID=true' \
  'LockPersonality=true' \
  'MemoryDenyWriteExecute=true' \
  'SystemCallArchitectures=native'; do
  [[ "$(grep -Fxc -- "$directive" "$unit")" == 1 ]] || fail "firewall unit lacks exact sandbox directive: $directive"
done
! grep -Eq '^ExecStop=' "$unit" || fail 'stopping the firewall unit must not remove the fail-closed policy'
grep -Fxq 'ExecReload=/usr/sbin/nft --file /opt/learncoding/infra/runner-vm/host-runner.nft' "$unit" ||
  fail 'firewall unit lacks atomic idempotent reload'

printf '%s\n' 'runner-firewall-tests-ok'
