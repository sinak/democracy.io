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
scp -p "$here/cloudflared/config.yml" "$here/cloudflared/credentials.json" "$target:$dir/cloudflared/"
# Replace the complete set so a retired office cannot survive a deploy.
stage="$(ssh "$target" "mktemp -d $dir/members.XXXXXXXX")"
scp -p "$here"/../members/*.yaml "$target:$stage/"
ssh "$target" "cd $dir && chmod 600 sender.env && chmod 755 cloudflared '$stage' && chmod 644 cloudflared/* sender.mjs '$stage'/*.yaml &&
  rm -rf members && mv '$stage' members &&
  docker compose up -d --build && sleep 5 && docker compose ps &&
  docker compose exec -T sender node -e \"fetch('http://127.0.0.1:8788/health').then(r => process.exit(r.ok ? 0 : 1))\""
echo "Sender is up. Check https://sender.democracy.io/health"
