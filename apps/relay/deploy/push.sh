#!/usr/bin/env bash
# Builds the relay and starts it on the droplet. Run from the repo root on a machine
# that can SSH to the droplet:  apps/relay/deploy/push.sh root@209.38.77.171
# The droplet needs Docker with the compose plugin. Before the first run:
#   - make-tunnel.sh has written ./cloudflared/ (tunnel config and credentials), and
#   - ./relay.env exists (from relay.env.example: relay secret, Phantom URL and key).
# Both are copied with mode 600 and are gitignored.
set -euo pipefail
target="${1:?usage: push.sh user@droplet}"
dir=/opt/dio-relay
here="$(cd "$(dirname "$0")" && pwd)"

npm run build --workspace apps/relay
test -f "$here/relay.env" || { echo "Missing $here/relay.env (see relay.env.example)"; exit 1; }
test -f "$here/cloudflared/config.yml" || { echo "Missing cloudflared/config.yml: run make-tunnel.sh first"; exit 1; }
ssh "$target" "mkdir -p $dir/cloudflared && chmod 700 $dir $dir/cloudflared"
scp -p "$here/Dockerfile" "$here/compose.yml" "$here/relay.env" "$here/../dist/relay.mjs" "$target:$dir/"
scp -p "$here/cloudflared/config.yml" "$here/cloudflared/credentials.json" "$target:$dir/cloudflared/"
# cloudflared runs as a non-root user in its image, so it needs to read its files.
ssh "$target" "cd $dir && chmod 600 relay.env && chmod 644 cloudflared/* && docker compose up -d --build && sleep 5 && docker compose ps && docker compose exec -T relay wget -qO- http://127.0.0.1:8787/health"
echo
echo "Relay is up on the droplet. Check from anywhere: curl https://relay.democracy.io/health"
