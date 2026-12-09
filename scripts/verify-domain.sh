#!/usr/bin/env bash
# Check that the public domain is wired correctly before/after go-live.
#
#   ./scripts/verify-domain.sh              # uses iteron.deeven.me
#   DOMAIN=staging.iteron.deeven.me ./scripts/verify-domain.sh
#
# Exits non-zero if DNS, TLS, discovery, or the proof key is missing.
set -uo pipefail

DOMAIN="${DOMAIN:-iteron.deeven.me}"
APP="app.${DOMAIN}"
EDIT="edit.${DOMAIN}"
fail=0

note() { printf '\n== %s\n' "$*"; }
ok()   { printf '  ok    %s\n' "$*"; }
bad()  { printf '  FAIL  %s\n' "$*"; fail=1; }

resolve() {
  local host="$1" out
  out=$(getent ahosts "$host" 2>/dev/null | awk '{print $1}' | sort -u | tr '\n' ' ')
  [ -n "$out" ] && { ok "$host -> $out"; return 0; }
  bad "$host does not resolve"
  return 1
}

note "DNS"
for h in "$DOMAIN" "$APP" "$EDIT"; do resolve "$h" || true; done

note "TLS + HTTP"
for h in "$DOMAIN" "$APP" "$EDIT"; do
  code=$(curl -sS -o /dev/null -m 15 -w '%{http_code}' "https://$h/" 2>/dev/null)
  case "$code" in
    2*|3*|401|403) ok "https://$h/ -> $code" ;;
    000|"")        bad "https://$h/ unreachable" ;;
    *)             bad "https://$h/ -> $code" ;;
  esac
done

note "Discovery"
disc=$(curl -sS -m 20 "https://$EDIT/hosting/discovery" 2>/dev/null)
if [ -z "$disc" ]; then
  bad "no discovery document"
else
  echo "$disc" | grep -q '<proof-key' \
    && ok "proof-key present" \
    || bad "proof-key missing (unsigned WOPI; reject requests)"
  echo "$disc" | grep -q 'app\.' \
    && ok "discovery references the WOPI host" \
    || bad "discovery does not reference https://$APP"
  echo "$disc" | grep -q '<urlsrc' \
    && ok "urlsrc present" \
    || bad "urlsrc missing"
fi

note "Headers (editor)"
curl -sSI -m 15 "https://$EDIT/browser/dist/cool.html" 2>/dev/null \
  | sed -n '1,12p' | sed 's/^/  /'

note "Result"
if [ "$fail" -eq 0 ]; then
  echo "  all checks passed"
else
  echo "  one or more checks failed"
fi
exit "$fail"
