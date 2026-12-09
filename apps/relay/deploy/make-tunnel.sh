#!/usr/bin/env bash
# Creates the Cloudflare Tunnel for relay.democracy.io and writes the files the droplet
# needs into apps/relay/deploy/cloudflared/ (gitignored). Run once, from the repo root,
# on a Mac with cloudflared installed (brew install cloudflared):
#
#   cloudflared tunnel login          # one-time: a browser opens; pick democracy.io, Authorize
#   apps/relay/deploy/make-tunnel.sh
#
# Then push.sh copies everything to the droplet. Safe to re-run: an existing tunnel is reused.
set -euo pipefail
name="${TUNNEL_NAME:-dio-relay}"
host="${RELAY_HOST:-relay.democracy.io}"
here="$(cd "$(dirname "$0")" && pwd)"
out="$here/cloudflared"
mkdir -p "$out"
chmod 700 "$out"

if ! cloudflared tunnel info "$name" > /dev/null 2>&1; then
  cloudflared tunnel create "$name"
fi
id="$(cloudflared tunnel list --name "$name" --output json | jq -r '.[0].id')"
[ -n "$id" ] && [ "$id" != "null" ] || { echo "Could not find tunnel $name"; exit 1; }

# The credentials file is written by `tunnel create` on the machine that created it.
creds="$HOME/.cloudflared/$id.json"
[ -f "$creds" ] || { echo "Missing $creds (was the tunnel created on another machine?)"; exit 1; }
install -m 600 "$creds" "$out/credentials.json"

cat > "$out/config.yml" <<EOF
tunnel: $id
credentials-file: /etc/cloudflared/credentials.json
ingress:
  - hostname: $host
    service: http://relay:8787
  - service: http_status:404
EOF
chmod 600 "$out/config.yml"

# Points relay.democracy.io at the tunnel (a proxied CNAME to <id>.cfargotunnel.com).
cloudflared tunnel route dns "$name" "$host"
echo "Tunnel $name ($id) ready for $host. Next: apps/relay/deploy/push.sh <user@droplet>"
