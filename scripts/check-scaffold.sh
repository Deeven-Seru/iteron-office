#!/usr/bin/env bash
# Static checks for the scaffold: rendered brand, syntax, JSON/YAML, SVG,
# overlay marks, no leftover placeholders. Runs in CI.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

echo "== rendered brand =="
bash scripts/render-brand.sh branding/overlay "$tmp/brand" brand.config.json >/dev/null
if grep -RIn '__[A-Z_]*__' "$tmp/brand"; then
  echo "check-scaffold: leftover placeholders in rendered branding" >&2; exit 1
fi
if grep -RIn -E 'Collabora|Nextcloud' "$tmp/brand"; then
  echo "check-scaffold: upstream marks in rendered branding" >&2; exit 1
fi

echo "== source overlay =="
if grep -RIn -E 'Collabora|Nextcloud' branding/overlay --exclude='*.md'; then
  echo "check-scaffold: upstream marks in source overlay" >&2; exit 1
fi

echo "== shell syntax =="
for f in scripts/*.sh build/*.sh; do bash -n "$f"; done

echo "== python syntax =="
if command -v python3 >/dev/null; then
  find scripts -maxdepth 1 -name '*.py' -print0 | xargs -0 -r python3 -m py_compile
fi

echo "== JSON =="
python3 - <<'PY'
import json
json.load(open('brand.config.json'))
json.load(open('site/site.webmanifest'))
print('json ok')
PY

echo "== SVG =="
python3 - <<'PY'
import glob, xml.etree.ElementTree as ET
files = [f for f in glob.glob('branding/**/*.svg', recursive=True) + glob.glob('site/assets/*.svg') if f.endswith('.svg')]
bad = []
for f in files:
    try: ET.parse(f)
    except Exception as e: bad.append((f, str(e)))
assert not bad, bad
print(f"svg ok ({len(files)} files)")
PY

if python3 -c 'import yaml' 2>/dev/null; then
  echo "== YAML =="
  python3 - <<'PY'
import yaml
for f in ['wopi/openapi.yaml', '.github/workflows/build.yml', '.github/workflows/ci.yml',
          '.github/workflows/deploy-site.yml', 'infra/docker-compose.yml']:
    try:
        yaml.safe_load(open(f)); print('ok', f)
    except FileNotFoundError:
        pass
PY
fi

echo "check-scaffold: all good"
