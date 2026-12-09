# Brand asset manifest — Iteron Office

Installed 2026-12-09. All SVGs parse; all rasters are the stated size; the
favicon `.ico` contains 16/32/48; the maskable, Apple-touch and email logos are
fully opaque.

## Colour system

| Token | Hex | Use |
|---|---|---|
| `primary` | `#FF7A26` | core accent, focus, primary icons |
| `accent` | `#FF9E44` | gradient light / hover |
| `accentDeep` | `#F2560D` | gradient anchor / pressed |
| `dark` | `#0E0E10` | app canvas |
| `surface` | `#18191C` | panels, cards |
| `surfaceElevated` | `#26272B` | active tabs, hover |
| `border` | `#484A51` | dividers, rim light |
| `light` | `#F4F5F7` | text on dark |
| `textDark` | `#111318` | text on light |
| `danger` | `#E5484D` | destructive / error |

Ember gradient: `#FF9E44 → #FF7A26 → #F2560D`.

Tokens are exposed as CSS variables in `branding/tokens.css`.

## P0 — build inputs (received)

| File | Size / notes |
|---|---|
| `incoming/logo/logo-mark.svg` | 512×512, transparent, no text |
| `incoming/logo/logo-primary.svg` | 640×256, dark wordmark |
| `incoming/logo/logo-white.svg` | 640×256, all-white |
| `incoming/logo/logo-black.svg` | 640×256, one-colour `#0B0C0E` |
| `incoming/logo/wordmark.svg` | 420×110, wordmark only |
| `incoming/icons/favicon.svg` | 64×64 scalable |
| `incoming/palette/palette.md` | role → hex table |
| `incoming/fonts/Inter[opsz,wght].ttf` | SIL OFL, 100–900 |
| `incoming/fonts/JetBrainsMono-{Regular,Medium}.ttf` | SIL OFL |
| `incoming/fonts/OFL-{Inter,JetBrainsMono}.txt` | licences |

The wordmark in `logo-primary`, `logo-white`, `logo-black`, `wordmark` and both
`full-logo` files is **outlined to paths** (Inter Bold), so no font is needed at
render time.

## P0 — editor theme (installed in `branding/overlay/images/`)

These keep the exact filenames `browser/branding/brand.sh --overlay` looks up:

| File | Size |
|---|---|
| `toolbar-bg-logo.svg` | 30×30 |
| `toolbar-bg-logo-notebookbar.svg` | 30×30 |
| `compact-logo-text.svg` | 48×48 |
| `compact-logo-spreadsheet.svg` | 48×48 |
| `compact-logo-presentation.svg` | 48×48 |
| `compact-logo-drawing.svg` | 48×48 |
| `full-logo.svg` | 640×256, dark wordmark |
| `full-logo-white.svg` | 640×256, white wordmark |

## P1 — generated from the kit (present)

| File | Size / notes |
|---|---|
| `incoming/icons/icon-192.png` | 192×192, transparent |
| `incoming/icons/icon-512.png` | 512×512, transparent |
| `incoming/icons/icon-maskable-512.png` | 512×512, opaque, ~73% safe zone |
| `incoming/icons/apple-touch-icon.png` | 180×180, opaque |
| `incoming/icons/favicon.ico` | 16/32/48 |
| `incoming/social/og-image.png` | 1200×630 |
| `incoming/social/avatar.png` | 1024×1024 |
| `incoming/email/email-logo.png` | 600×160, white background |
| `incoming/email/invoice-logo.png` | 600×160, white background |
| `incoming/copy/tagline.txt` | “Your office, in the browser.” |
| `incoming/copy/description.md` | one-liner, paragraph, editorial rules |

## Outstanding

| Item | Why it matters |
|---|---|
| Legal entity details | address, VAT and copyright holder are still placeholders |
| Legal entity + address + VAT | invoices, DPA, copyright line |
| Product screenshots (3–5) | landing page and app store |
| Welcome-slideshow `.odp` | otherwise the upstream slideshow is disabled |
| Template thumbnails (P2) | optional polish |

## Regenerating rasters

```bash
npm i @resvg/resvg-js          # once
FONT_DIR=/path/to/Inter/static node scripts/render-icons.mjs
python3 scripts/make-favicon-ico.py
```

`FONT_DIR` must contain `Inter-Regular.ttf` and `Inter-Bold.ttf`; the repo copy
is a variable font, so instantiate it first (see `ASSETS.md` history in git) or
download the static weights from Google Fonts.

## Checks run

- 14 SVGs parse as XML.
- Rendered overlay has zero `__TOKEN__` leftovers and zero upstream marks.
- PWA/social/email rasters verified for dimensions and alpha.
- Font licences (OFL) are bundled next to the files.
