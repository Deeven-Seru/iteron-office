#!/usr/bin/env bash
# Static checks for site/.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT/site"

echo "== no placeholders =="
if grep -RIn '__[A-Z_]*__' .; then echo "check-site: placeholders"; exit 1; fi

echo "== local references =="
python3 - <<'PY'
import re, pathlib
root = pathlib.Path('.')
files = {str(p.relative_to(root)) for p in root.rglob('*') if p.is_file()}
problems = []
# Local pages linked with clean URLs; map to generated files.
for page in root.glob('*.html'):
    for ref in re.findall(r'(?:href|src)="([^"]+)"', page.read_text()):
        if ref.startswith(('http://','https://','mailto:','#','data:')): continue
        path = ref.split('#')[0].split('?')[0].lstrip('/')
        if not path: continue
        # assets are exact; pages served from .html or clean routes
        candidates = {path, path + '.html', path + '/index.html'}
        if not (candidates & files):
            problems.append((page.name, ref))
if problems:
    print('\n'.join(f"  {p}: {r}" for p, r in problems)); raise SystemExit(1)
print("local references ok")
PY

echo "check-site: all good"
