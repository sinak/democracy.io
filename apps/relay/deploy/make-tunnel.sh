#!/usr/bin/env bash
# Creates the Cloudflare Tunnel for relay.democracy.io and writes the files the droplet
# needs into apps/relay/deploy/cloudflared/ (gitignored). Run once, from the repo root,
# on a Mac with cloudflared installed (brew install cloudflared):
#
#   cloudflared tunnel login          # one-time: a browser opens; pick democracy.io, Authorize
#   apps/relay/deploy/make-tunnel.sh
#
# Then add the DNS record it prints (or set ROUTE_DNS=1, see below), and push.sh copies
# everything to the droplet. Safe to re-run: an existing tunnel is reused.
set -euo pipefail
name="${TUNNEL_NAME:-dio-relay}"
host="${RELAY_HOST:-relay.democracy.io}"
here="$(cd "$(dirname "$0")" && pwd)"
out="$here/cloudflared"
mkdir -p "$out"
chmod 700 "$out"

# A neutral, empty config: otherwise cloudflared reads ~/.cloudflared/config.yml, which
# may belong to another tunnel on this Mac and silently redirect the commands below.
neutral="$(mktemp)"
trap 'rm -f "$neutral"' EXIT
cf() { cloudflared --config "$neutral" "$@"; }

# `tunnel info` exits 0 even for a missing tunnel, so look the name up in the list.
tunnel_id() { cf tunnel list --name "$name" --output json | jq -r '.[0].id // empty'; }
id="$(tunnel_id)"
if [ -z "$id" ]; then
  cf tunnel create "$name"
  id="$(tunnel_id)"
fi
[ -n "$id" ] || { echo "Could not find tunnel $name"; exit 1; }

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

# relay.democracy.io must be a proxied CNAME to <id>.cfargotunnel.com in the democracy.io
# zone. `tunnel route dns` writes into whichever zone `cloudflared tunnel login` picked: if
# that was another domain, it creates relay.democracy.io.<other-domain> there instead. So
# it only runs when asked; by default the record is printed for the dashboard.
if [ "${ROUTE_DNS:-0}" = "1" ]; then
  cf tunnel route dns "$id" "$host"
  echo "Check that the record landed in the democracy.io zone, not in another domain."
else
  echo "Add this DNS record in the democracy.io zone (Cloudflare dashboard, DNS, Add record):"
  echo "  Type CNAME, Name ${host%%.*}, Target $id.cfargotunnel.com, Proxied"
fi
echo "Tunnel $name ($id) ready for $host. Next: apps/relay/deploy/push.sh <user@droplet>"
