#!/usr/bin/bash
set -Eeuo pipefail
umask 077

readonly PATH=/usr/sbin:/usr/bin:/sbin:/bin
export PATH

fail() {
  printf 'FAIL: %s\n' "$*" >&2
  exit 1
}

(( EUID == 0 )) || fail 'runner packet tests require Linux root'
for command_name in ip nft python3 sysctl; do
  command -v "$command_name" >/dev/null || fail "$command_name is required"
done

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd -P)"
command -v node >/dev/null || fail 'node is required'
command -v docker >/dev/null || fail 'docker is required'
node "$repo_root/infra/tests/runner-route-topology.test.mjs"

host_policy="$repo_root/infra/runner-vm/host-runner.nft"
guest_policy="$repo_root/infra/runner-vm/guest-runner.nft"
[[ -f "$host_policy" && -f "$guest_policy" ]] || fail 'runner firewall policies are missing'

suffix="${BASHPID:-$$}"
fw="cfw-$suffix"
app="cap-$suffix"
guest="cgu-$suffix"
peer="cpe-$suffix"
evil="cev-$suffix"
namespaces=("$fw" "$app" "$guest" "$peer" "$evil")
server4_pid=
server6_pid=
wrong_port_pid=
peer_server_pid=
evil_server_pid=
host_server_pids=()
work="$(mktemp -d /tmp/codestead-packet-test.XXXXXX)"

cleanup() {
  local status=$?
  trap - EXIT HUP INT TERM
  [[ -n "$server4_pid" ]] && kill "$server4_pid" >/dev/null 2>&1 || true
  [[ -n "$server6_pid" ]] && kill "$server6_pid" >/dev/null 2>&1 || true
  [[ -n "$wrong_port_pid" ]] && kill "$wrong_port_pid" >/dev/null 2>&1 || true
  [[ -n "$peer_server_pid" ]] && kill "$peer_server_pid" >/dev/null 2>&1 || true
  [[ -n "$evil_server_pid" ]] && kill "$evil_server_pid" >/dev/null 2>&1 || true
  for pid in "${host_server_pids[@]}"; do
    kill "$pid" >/dev/null 2>&1 || true
  done
  for namespace in "${namespaces[@]}"; do
    ip netns del "$namespace" >/dev/null 2>&1 || true
  done
  [[ -d "$work" && ! -L "$work" && "$work" == /tmp/codestead-packet-test.* ]] && rm -rf -- "$work"
  exit "$status"
}
trap cleanup EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

cat >"$work/server.py" <<'PY'
import socket
import sys

family = socket.AF_INET6 if sys.argv[1] == "6" else socket.AF_INET
port = int(sys.argv[2]) if len(sys.argv) > 2 else 4100
address = ("::", port) if family == socket.AF_INET6 else ("0.0.0.0", port)
with socket.socket(family, socket.SOCK_STREAM) as server:
    if family == socket.AF_INET6:
        server.setsockopt(socket.IPPROTO_IPV6, socket.IPV6_V6ONLY, 1)
    server.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    server.bind(address)
    server.listen(16)
    while True:
        connection, _ = server.accept()
        with connection:
            connection.settimeout(2)
            if connection.recv(16) == b"ping":
                connection.sendall(b"pong")
PY

cat >"$work/client.py" <<'PY'
import socket
import sys

host = sys.argv[1]
family = socket.AF_INET6 if ":" in host else socket.AF_INET
port = int(sys.argv[2]) if len(sys.argv) > 2 else 4100
source = sys.argv[3] if len(sys.argv) > 3 else None
try:
    with socket.socket(family, socket.SOCK_STREAM) as client:
        client.settimeout(1.2)
        if source is not None:
            client.bind((source, 0))
        client.connect((host, port))
        client.sendall(b"ping")
        if client.recv(16) != b"pong":
            raise OSError("unexpected response")
except OSError:
    raise SystemExit(1)
PY
cat >"$work/udp.py" <<'PY'
import socket
import sys

# udp.py serve PORT | udp.py ask HOST PORT SOURCE_PORT
if sys.argv[1] == "serve":
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as server:
        server.bind(("0.0.0.0", int(sys.argv[2])))
        while True:
            data, peer = server.recvfrom(16)
            if data == b"ping":
                server.sendto(b"pong", peer)
try:
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as client:
        client.settimeout(1.2)
        client.bind(("0.0.0.0", int(sys.argv[4])))
        client.connect((sys.argv[2], int(sys.argv[3])))
        client.send(b"ping")
        if client.recv(16) != b"pong":
            raise OSError("unexpected response")
except OSError:
    raise SystemExit(1)
PY
chmod 0555 "$work/server.py" "$work/client.py" "$work/udp.py"

for namespace in "${namespaces[@]}"; do
  ip netns add "$namespace"
  ip -n "$namespace" link set lo up
done

ip link add cdst-run0 type veth peer name app0
ip link set cdst-run0 netns "$fw"
ip link set app0 netns "$app"

ip link add guestport type veth peer name guest0
ip link set guestport netns "$fw"
ip link set guest0 netns "$guest"
ip -n "$guest" link set guest0 address 52:54:00:20:00:12

ip link add peerport type veth peer name peer0
ip link set peerport netns "$fw"
ip link set peer0 netns "$peer"

ip link add evil0 type veth peer name evilpeer
ip link set evil0 netns "$fw"
ip link set evilpeer netns "$evil"

ip -n "$fw" link add virbr0 type bridge
ip -n "$fw" link set virbr0 up
ip -n "$fw" link set guestport master virbr0
ip -n "$fw" link set peerport master virbr0
ip -n "$fw" link set guestport up
ip -n "$fw" link set peerport up

ip -n "$fw" address add 172.29.40.1/24 dev cdst-run0
ip -n "$app" address add 172.29.40.2/24 dev app0
ip -n "$fw" address add 192.168.122.1/24 dev virbr0
ip -n "$guest" address add 192.168.122.12/24 dev guest0
ip -n "$app" address add 172.29.40.3/24 dev app0
ip -n "$peer" address add 192.168.122.13/24 dev peer0
ip -n "$fw" address add 10.55.0.1/24 dev evil0
ip -n "$evil" address add 10.55.0.2/24 dev evilpeer

ip -n "$fw" -6 address add fd29::1/64 dev cdst-run0
ip -n "$app" -6 address add fd29::2/64 dev app0
ip -n "$fw" -6 address add fd12::1/64 dev virbr0
ip -n "$guest" -6 address add fd12::12/64 dev guest0
ip -n "$peer" -6 address add fd12::13/64 dev peer0

for endpoint in \
  "$fw:cdst-run0" "$app:app0" "$guest:guest0" "$peer:peer0" "$fw:evil0" "$evil:evilpeer"; do
  namespace="${endpoint%%:*}"
  interface="${endpoint#*:}"
  ip -n "$namespace" link set "$interface" up
done

ip -n "$app" route add default via 172.29.40.1
ip -n "$guest" route add default via 192.168.122.1
ip -n "$evil" route add default via 10.55.0.1
ip -n "$app" -6 route add default via fd29::1
ip -n "$guest" -6 route add default via fd12::1
ip netns exec "$fw" sysctl -q -w net.ipv4.ip_forward=1 >/dev/null
ip netns exec "$fw" sysctl -q -w net.ipv6.conf.all.forwarding=1 >/dev/null

ip netns exec "$fw" nft --file "$host_policy"
ip netns exec "$guest" nft --file "$guest_policy"

ip netns exec "$guest" python3 "$work/server.py" 4 &
server4_pid=$!
ip netns exec "$guest" python3 "$work/server.py" 6 &
server6_pid=$!
ip netns exec "$guest" python3 "$work/server.py" 4 4200 &
wrong_port_pid=$!
ip netns exec "$peer" python3 "$work/server.py" 4 &
peer_server_pid=$!
ip netns exec "$evil" python3 "$work/server.py" 4 &
evil_server_pid=$!

for _ in {1..30}; do
  if ip netns exec "$fw" python3 "$work/client.py" 192.168.122.12; then
    ready=1
    break
  fi
  sleep 0.1
done
[[ "${ready:-0}" == 1 ]] || fail 'the guest test server did not become reachable from the exact host gateway'

for endpoint in 'guest 4200' 'peer 4100' 'evil 4100'; do
  read -r namespace_role port <<<"$endpoint"
  namespace="${!namespace_role}"
  ready=0
  for _ in {1..30}; do
    if ip netns exec "$namespace" python3 "$work/client.py" 127.0.0.1 "$port"; then
      ready=1
      break
    fi
    sleep 0.1
  done
  [[ "$ready" == 1 ]] || fail "negative-control server did not become reachable in $namespace_role on port $port"
done

ip netns exec "$app" python3 "$work/client.py" 192.168.122.12 ||
  fail 'the exact runner gateway source could not reach the runner API'
if ip netns exec "$app" python3 "$work/client.py" 192.168.122.12 4100 172.29.40.3; then
  fail 'a same-interface non-gateway source reached the runner API'
fi
if ip netns exec "$app" python3 "$work/client.py" 192.168.122.13; then
  fail 'the runner gateway reached a different guest destination'
fi
if ip netns exec "$app" python3 "$work/client.py" 192.168.122.12 4200; then
  fail 'the runner gateway reached an unreviewed guest port'
fi
if ip netns exec "$app" python3 "$work/client.py" 10.55.0.2; then
  fail 'the runner gateway reached a routed LAN or internet destination'
fi
if ip netns exec "$peer" python3 "$work/client.py" 192.168.122.12; then
  fail 'a peer guest reached the runner API directly'
fi
if ip netns exec "$evil" python3 "$work/client.py" 192.168.122.12; then
  fail 'an untrusted routed IPv4 client reached the runner API'
fi
if ip netns exec "$app" python3 "$work/client.py" fd12::12; then
  fail 'the runner gateway reached the runner API over an unreviewed IPv6 path'
fi

# From the runner VM to this host. Port 4300 stands for a host service, and 4500
# for a published container port: Docker redirects those with a DNAT.
for arguments in '4 4300' '6 4300' '4 53'; do
  read -r family port <<<"$arguments"
  ip netns exec "$fw" python3 "$work/server.py" "$family" "$port" &
  host_server_pids+=("$!")
done
for port in 53 67 4300; do
  ip netns exec "$fw" python3 "$work/udp.py" serve "$port" &
  host_server_pids+=("$!")
done
ip netns exec "$fw" nft --file - <<'NFT'
table ip codestead_test_publish {
  chain prerouting {
    type nat hook prerouting priority dstnat;
    ip daddr 192.168.122.1 tcp dport 4500 dnat to 10.55.0.2:4100
  }
}
NFT
ip -n "$peer" route add default via 192.168.122.1

in_guest() { ip netns exec "$guest" python3 "$work/$1" "${@:2}"; }
in_peer() { ip netns exec "$peer" python3 "$work/$1" "${@:2}"; }
reaches() {
  local description="$1" _
  shift
  for _ in {1..20}; do
    if "$@"; then return; fi
    sleep 0.1
  done
  fail "$description"
}
refused() {
  local description="$1"
  shift
  if "$@"; then fail "$description"; fi
}
# All probes run side by side: a refused one takes a whole timeout.
host_services() {
  local verdict="$1" sender="$2" note="$3" pid pids=()
  "$verdict" "$note: host TCP on virbr0" "$sender" client.py 192.168.122.1 4300 & pids+=("$!")
  "$verdict" "$note: host TCP on another host address" "$sender" client.py 10.55.0.1 4300 & pids+=("$!")
  "$verdict" "$note: host TCP on the runner bridge address" "$sender" client.py 172.29.40.1 4300 & pids+=("$!")
  "$verdict" "$note: host TCP over IPv6" "$sender" client.py fd12::1 4300 & pids+=("$!")
  "$verdict" "$note: host UDP" "$sender" udp.py ask 192.168.122.1 4300 5000 & pids+=("$!")
  "$verdict" "$note: published container port" "$sender" client.py 192.168.122.1 4500 & pids+=("$!")
  for pid in "${pids[@]}"; do
    wait "$pid" || exit 1
  done
}

# Control: without the policy the VM reaches all of them, so a refusal below is
# the policy's work and not a broken test server. Hostile code with root in the VM
# removes the VM's own firewall first, so that one is gone too.
ip netns exec "$guest" nft delete table inet codestead_runner_guest
ip netns exec "$fw" nft delete table inet codestead_runner
host_services reaches in_guest 'control without the policy'
ip netns exec "$fw" nft --file "$host_policy"

host_services refused in_guest 'the runner VM reached the host'
refused 'the runner VM reached the DHCP port from another source port' in_guest udp.py ask 192.168.122.1 67 5000
refused 'the runner VM reached a DNS port that is not the bridge address' in_guest client.py 10.55.0.1 53

reaches 'the runner VM lost DHCP' in_guest udp.py ask 192.168.122.1 67 68
reaches 'the runner VM lost DNS over UDP' in_guest udp.py ask 192.168.122.1 53 5000
reaches 'the runner VM lost DNS over TCP' in_guest client.py 192.168.122.1 53
reaches 'the runner VM lost its outside connections' in_guest client.py 10.55.0.2 4100
reaches 'the host lost its connection to the runner VM' ip netns exec "$fw" python3 "$work/client.py" 192.168.122.12

# Another VM on the same bridge is not filtered.
host_services reaches in_peer 'another VM lost the host'

# Root in the VM can change its address or its MAC. One of them is not enough.
# Only the MAC rule covers IPv6, but libvirt turns IPv6 off on this bridge.
ip -n "$guest" address del 192.168.122.12/24 dev guest0
ip -n "$guest" address add 192.168.122.14/24 dev guest0
ip -n "$guest" route replace default via 192.168.122.1
reaches 'control: the changed address does not work at all' in_guest client.py 10.55.0.2 4100
host_services refused in_guest 'the runner VM reached the host with another address'

ip -n "$guest" address flush dev guest0 scope global
ip -n "$guest" link set guest0 address 52:54:00:20:00:99
ip netns exec "$fw" sysctl -q -w net.ipv6.conf.virbr0.disable_ipv6=1 >/dev/null
ip -n "$guest" address add 192.168.122.12/24 dev guest0
ip -n "$guest" route replace default via 192.168.122.1
ip -n "$fw" neighbor flush dev virbr0
reaches 'control: the changed MAC does not work at all' in_guest client.py 10.55.0.2 4100
host_services refused in_guest 'the runner VM reached the host with another MAC'

printf '%s\n' 'runner-firewall-packet-tests-ok'
