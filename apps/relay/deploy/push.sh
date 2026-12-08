#!/usr/bin/env bash
# Builds the relay and starts it on the droplet. Run from the repo root on a machine
# that can SSH to the droplet:  apps/relay/deploy/push.sh root@209.38.77.171
# The droplet needs Docker with the compose plugin, and /opt/dio-relay/relay.env
# filled in from relay.env.example (this script never copies secrets).
set -euo pipefail
target="${1:?usage: push.sh user@droplet}"
dir=/opt/dio-relay
here="$(cd "$(dirname "$0")" && pwd)"

npm run build --workspace apps/relay
ssh "$target" "mkdir -p $dir && test -f $dir/relay.env || { echo 'Missing $dir/relay.env (see relay.env.example)'; exit 1; }"
scp "$here/Dockerfile" "$here/compose.yml" "$here/relay.env.example" "$here/../dist/relay.mjs" "$target:$dir/"
ssh "$target" "cd $dir && chmod 600 relay.env && docker compose up -d --build && sleep 5 && docker compose ps && docker compose exec -T relay wget -qO- http://127.0.0.1:8787/health"
echo
echo "Relay is up on the droplet. Check from anywhere: curl https://relay.democracy.io/health"
