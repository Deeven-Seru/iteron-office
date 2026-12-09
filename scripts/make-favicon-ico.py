#!/usr/bin/env python3
"""Build branding/incoming/icons/favicon.ico from the rendered PNGs.

    python3 scripts/make-favicon-ico.py [PNG_DIR]

PNG_DIR defaults to $TMPDIR/favicon/{16,32,48}.png (written by
scripts/render-icons.mjs). Requires Pillow.
"""
import os
import sys
from pathlib import Path

try:
    from PIL import Image
except ImportError:
    sys.exit("make-favicon-ico: Pillow is required (pip install pillow)")

ROOT = Path(__file__).resolve().parent.parent
png_dir = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(
    os.environ.get("RENDER_TMP", "/tmp/iteron-render")
)
out = ROOT / "branding/incoming/icons/favicon.ico"

base_path = png_dir / "favicon-48.png"
if not base_path.exists():
    sys.exit(f"make-favicon-ico: missing {base_path} (run render-icons.mjs first)")

base = Image.open(base_path).convert("RGBA")
base.save(out, format="ICO", sizes=[(16, 16), (32, 32), (48, 48)])
print(f"make-favicon-ico: wrote {out} (16/32/48)")
