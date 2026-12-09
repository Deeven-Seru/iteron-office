#!/usr/bin/env bash
# Create/update the Iteron DNS records in Cloudflare.
#
#   export CLOUDFLARE_API_TOKEN=...   # Zone:Read + DNS:Edit on deeven.me
#   ORIGIN_IP=203.0.113.10 ./scripts/cloudflare-dns.sh
#
# Optional:
#   ZONE_NAME=deeven.me        parent zone
#   SUBDOMAIN=iteron           label under the zone
#   EDIT_PROXIED=false         keep the editor grey-clouded (recommended)
#   DRY_RUN=1                  print the calls without changing anything
#
# This is the A/AAAA-record path. If you use a Cloudflare Tunnel instead, do NOT
# run this: `cloudflared tunnel route dns` creates the CNAMEs for you.
set -euo pipefail

: "${CLOUDFLARE_API_TOKEN:?set CLOUDFLARE_API_TOKEN (Zone:Read + DNS:Edit)}"
: "${ORIGIN_IP:?set ORIGIN_IP to the origin IPv4 address}"

ZONE_NAME="${ZONE_NAME:-deeven.me}"
SUBDOMAIN="${SUBDOMAIN:-iteron}"
EDIT_PROXIED="${EDIT_PROXIED:-false}"
DRY_RUN="${DRY_RUN:-0}"

BASE="${SUBDOMAIN}.${ZONE_NAME}"
APP="app.${BASE}"
EDIT="edit.${BASE}"
API="${API:-https://api.cloudflare.com/client/v4}"

AUTH=(-H "Authorization: Bearer ${CLOUDFLARE_API_TOKEN}" -H "Content-Type: application/json")

json_get() {
  # json_get '<json>' '<python expression on d>'
  python3 -c 'import sys,json; d=json.load(sys.stdin); print(eval(sys.argv[1]))' "$1"
}

api() {
  local method="$1" path="$2" body="${3:-}"
  if [ -n "$body" ]; then
    curl -sS -X "$method" "${AUTH[@]}" "$API$path" --data "$body"
  else
    curl -sS -X "$method" "${AUTH[@]}" "$API$path"
  fi
}

echo "== zone $ZONE_NAME"
zone_json=$(api GET "/zones?name=${ZONE_NAME}")
if [ "$(json_get 'd.get("success")' <<<"$zone_json")" != "True" ]; then
  echo "cloudflare-dns: API error: $zone_json" >&2
  exit 1
fi
zone_id=$(json_get 'd["result"][0]["id"]' <<<"$zone_json")
if [ -z "$zone_id" ] || [ "$zone_id" = "None" ]; then
  echo "cloudflare-dns: zone $ZONE_NAME not found for this token" >&2
  exit 1
fi
echo "   zone_id=$zone_id"

upsert() {
  local name="$1" type="$2" content="$3" proxied="$4"
  local list id body resp
  list=$(api GET "/zones/${zone_id}/dns_records?type=${type}&name=${name}")
  id=$(json_get 'd["result"][0]["id"] if d.get("result") else ""' <<<"$list")

  body=$(python3 - "$name" "$type" "$content" "$proxied" <<'PY'
import json, sys
name, rtype, content, proxied = sys.argv[1:5]
print(json.dumps({
    "type": rtype,
    "name": name,
    "content": content,
    "proxied": proxied == "true",
    "ttl": 1,
    "comment": "iteron office",
}))
PY
)

  if [ "$DRY_RUN" = "1" ]; then
    if [ -n "$id" ]; then
      echo "   [dry-run] PUT  $type $name -> $content (proxied=$proxied)"
    else
      echo "   [dry-run] POST $type $name -> $content (proxied=$proxied)"
    fi
    return
  fi

  if [ -n "$id" ]; then
    resp=$(api PUT "/zones/${zone_id}/dns_records/${id}" "$body")
    verb="updated"
  else
    resp=$(api POST "/zones/${zone_id}/dns_records" "$body")
    verb="created"
  fi

  if [ "$(json_get 'd.get("success")' <<<"$resp")" = "True" ]; then
    echo "   $verb $type $name -> $content (proxied=$proxied)"
  else
    echo "   FAILED $type $name: $resp" >&2
    return 1
  fi
}

echo "== records"
upsert "$BASE"                A     "$ORIGIN_IP" true
upsert "www.${BASE}"          CNAME "$BASE"     true
upsert "$APP"                 A     "$ORIGIN_IP" true
upsert "$EDIT"                A     "$ORIGIN_IP" "$EDIT_PROXIED"
upsert "api.${BASE}"          A     "$ORIGIN_IP" true

echo
echo "Next: ./scripts/verify-domain.sh"
if [ "$EDIT_PROXIED" = "true" ]; then
  echo "WARNING: edit is proxied. Keep tenant uploads under the Cloudflare plan"
  echo "         limit (100 MB on Free) or grey-cloud it (EDIT_PROXIED=false)."
fi
