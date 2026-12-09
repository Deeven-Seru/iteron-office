#!/usr/bin/env bash
# Render the brand overlay by substituting values from brand.config.json.
#
# Usage: render-brand.sh [SRC_OVERLAY] [OUT_DIR] [CONFIG]
#
# The overlay is copied to OUT_DIR and every text file has __TOKEN__ placeholders
# replaced. Unknown tokens are left untouched and reported, so a typo fails loudly
# instead of shipping "__BRAND__" to users.
set -euo pipefail

SRC="${1:-branding/overlay}"
OUT="${2:-/tmp/brand-overlay}"
CONFIG="${3:-brand.config.json}"

[ -d "$SRC" ] || { echo "render-brand: missing overlay dir: $SRC" >&2; exit 1; }
[ -f "$CONFIG" ] || { echo "render-brand: missing config: $CONFIG" >&2; exit 1; }

rm -rf "$OUT"
mkdir -p "$OUT"
cp -a "$SRC/." "$OUT/"

python3 - "$CONFIG" "$OUT" <<'PY'
import json, os, sys

config_path, out_dir = sys.argv[1], sys.argv[2]
with open(config_path, encoding="utf-8") as fh:
    cfg = json.load(fh)

colors = cfg.get("colors", {})
tokens = {
    "__BRAND__": cfg.get("name", ""),
    "__LEGAL_ENTITY__": cfg.get("legalName", ""),
    "__DOMAIN__": cfg.get("domain", ""),
    "__APP_HOST__": cfg.get("appHost", ""),
    "__EDITOR_HOST__": cfg.get("editorHost", ""),
    "__SUPPORT_URL__": cfg.get("supportUrl", ""),
    "__PRIVACY_URL__": cfg.get("privacyUrl", ""),
    "__TERMS_URL__": cfg.get("termsUrl", ""),
    "__COPYRIGHT__": cfg.get("copyright", ""),
    "__PRIMARY__": colors.get("primary", ""),
    "__ACCENT__": colors.get("accent", ""),
    "__ACCENT_DEEP__": colors.get("accentDeep", ""),
    "__SURFACE__": colors.get("surface", ""),
    "__SURFACE_ELEVATED__": colors.get("surfaceElevated", ""),
    "__BORDER__": colors.get("border", ""),
    "__DARK__": colors.get("dark", ""),
    "__LIGHT__": colors.get("light", ""),
    "__TEXT_DARK__": colors.get("textDark", ""),
    "__DANGER__": colors.get("danger", ""),
}

missing = [k for k, v in tokens.items() if not v or "____" in v or v.startswith("__")]
if missing:
    print("render-brand: config still has placeholders for: " + ", ".join(missing), file=sys.stderr)
    sys.exit(1)

text_ext = {".js", ".ts", ".css", ".scss", ".svg", ".html", ".json", ".md", ".txt", ".xml", ".yml", ".yaml"}

def render(path):
    with open(path, "r", encoding="utf-8") as fh:
        data = fh.read()
    original = data
    for token, value in tokens.items():
        data = data.replace(token, value)
    leftover = sorted({t for t in tokens if t in data})
    if leftover:
        raise SystemExit(f"render-brand: {path} still contains {leftover}")
    if data != original:
        with open(path, "w", encoding="utf-8") as fh:
            fh.write(data)

for root, _dirs, files in os.walk(out_dir):
    for name in files:
        path = os.path.join(root, name)
        if os.path.splitext(name)[1].lower() in text_ext:
            render(path)

print(f"render-brand: wrote {out_dir} from {config_path}")
PY
