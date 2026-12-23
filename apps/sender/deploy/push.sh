#!/usr/bin/env bash
# Run after make-tunnel.sh and creating sender.env.
set -euo pipefail
target="${1:?usage: push.sh user@droplet}"
dir=/opt/dio-sender
here="$(cd "$(dirname "$0")" && pwd)"

# https://github.com/microsoft/playwright/blob/v1.63.0/utils/docker/seccomp_profile.json
test -s "$here/seccomp_profile.json" || { echo "Missing Playwright seccomp profile. Chromium needs its sandbox."; exit 1; }
test -s "$here/sender.env" || { echo "Create sender.env from sender.env.example first."; exit 1; }
test -s "$here/cloudflared/credentials.json" && test -s "$here/cloudflared/config.yml" || {
  echo "Run make-tunnel.sh first."
  exit 1
}
cd "$here/../../.."
npm run build --workspace apps/sender
ssh "$target" 'bash -s' <<'REMOTE'
set -euo pipefail
if [ ! -x /usr/sbin/nft ]; then
  echo "Install nftables on the sender droplet first (apt install nftables)." >&2
  exit 1
fi
networks="$(docker network ls --format '{{.Name}}')"
if grep -Fxq dio-sender_default <<<"$networks" || {
  grep -Fxq dio-sender <<<"$networks" &&
  [ "$(docker network inspect dio-sender --format '{{index .Options "com.docker.network.bridge.name"}} {{.EnableIPv6}}')" != "dio-sender0 false" ]
}; then
  echo "Old sender network. Run docker compose down in /opt/dio-sender without -v, then deploy again." >&2
  exit 1
fi
key=kernel.apparmor_restrict_unprivileged_userns
if [ -e /proc/sys/kernel/apparmor_restrict_unprivileged_userns ] && [ "$(sysctl -n "$key")" != 0 ]; then
  echo "Chromium needs unprivileged user namespaces. Review this host-wide change first."
  echo "sudo sysctl -w $key=0"
  echo "To keep it after reboot, add $key=0 to /etc/sysctl.d/90-sender.conf."
  exit 1
fi
REMOTE
ssh "$target" "mkdir -p $dir/cloudflared && chmod 700 $dir $dir/cloudflared"
scp -p "$here/Dockerfile" "$here/.dockerignore" "$here/compose.yml" "$here/seccomp_profile.json" "$here/sender.env" "$here/../dist/sender.mjs" "$target:$dir/"
scp -p "$here/sender-firewall.nft" "$here/firewall-docker.conf" "$here/firewall-nftables.conf" "$here/check-network.mjs" "$target:$dir/"
scp -p "$here/cloudflared/config.yml" "$here/cloudflared/credentials.json" "$target:$dir/cloudflared/"
# Replace the complete set so a retired office cannot survive a deploy.
stage="$(ssh "$target" "mktemp -d $dir/members.XXXXXXXX")"
scp -p "$here"/../members/*.yaml "$target:$stage/"
ssh "$target" "cd $dir && bash -s -- '$stage'" <<'REMOTE'
set -euo pipefail
stage="$1"
chmod 600 sender.env
chmod 755 cloudflared "$stage"
chmod 644 cloudflared/* sender.mjs "$stage"/*.yaml
rm -rf members
mv "$stage" members

mkdir -p /etc/systemd/system/docker.service.d /etc/systemd/system/nftables.service.d
install -m 644 firewall-docker.conf /etc/systemd/system/docker.service.d/dio-sender.conf
install -m 644 firewall-nftables.conf /etc/systemd/system/nftables.service.d/dio-sender.conf
systemctl daemon-reload
nft -f sender-firewall.nft

# Don't leave it running, or reachable, if a check fails. The journal stays.
trap 'echo "Deploy failed. Stopping the sender." >&2; docker compose stop' ERR
docker compose up -d --build sender
nft list table inet dio_sender
gateway="$(docker network inspect dio-sender --format '{{(index .IPAM.Config 0).Gateway}}')"
docker compose exec -T sender node --input-type=module - "$gateway" < check-network.mjs
docker compose up -d cloudflared
docker compose ps
REMOTE
# Through the tunnel, as the site reaches it.
url="https://${SENDER_HOST:-sender.democracy.io}/health"
curl -fsS --max-time 10 --retry 10 --retry-delay 3 --retry-all-errors -o /dev/null "$url" || {
  echo "The sender passed its own checks, but $url doesn't answer. Check cloudflared's log and the DNS record." >&2
  exit 1
}
echo "Sender is up: $url"
