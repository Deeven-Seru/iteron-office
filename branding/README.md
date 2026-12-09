# Brand overlay

Everything here is **our** work, licensed Apache-2.0. It is applied *on top of* the
upstream Apache-2.0 theme with `browser/branding/brand.sh --overlay`, after the
source build has produced an unbranded `browser/dist`.

## How the overlay works

`brand.sh --overlay DIR OUTDIR CO-theme` copies `DIR/sass/` over the base Sass,
uses `DIR/branding.js` as the product script, and replaces any image referenced by
the generated CSS with the file of the same name under `DIR/images/`.

That means:

- To change the **product name / links**, edit `overlay/branding.js`.
- To change a **logo or icon**, add a file with the *exact upstream filename* to
  `overlay/images/`.
- To change **colours**, add `overlay/sass/def/_CO-theme-1.1.scss` (a copy of the
  upstream file with the palette changed). Keep it small and rebase it when we bump
  the upstream source.

`scripts/render-brand.sh` substitutes `brand.config.json` into every text file
before the build, so the same overlay works for staging and production.

## Images to provide

These are the names the upstream theme references. Drop real SVG/PNG assets in
`overlay/images/` with these exact names.

| File | Size / use |
|---|---|
| `toolbar-bg-logo.svg` | 30×30, toolbar logo |
| `toolbar-bg-logo-notebookbar.svg` | 30×30, notebookbar logo |
| `compact-logo-text.svg` | 48×48, compact mode, text docs |
| `compact-logo-spreadsheet.svg` | 48×48, compact mode, calc |
| `compact-logo-presentation.svg` | 48×48, compact mode, impress |
| `compact-logo-drawing.svg` | 48×48, compact mode, draw |
| `full-logo.svg` | ~600×250, about dialog / light |
| `full-logo-white.svg` | ~600×250, about dialog / dark |

Plus, outside the theme overlay:

| Asset | Where |
|---|---|
| `favicon.ico` / `favicon.svg` | `browser/` build inputs |
| App icons (192, 512, maskable) | PWA manifest + mobile shells |
| Welcome slideshow | `browser/welcome-slideshow/` (replace or disable) |
| Email/logo header | our SaaS app, not the editor |

## Rules

1. **No Collabora or Nextcloud marks.** Not in filenames, SVG metadata, comments,
   `inkscape:export-filename`, or embedded raster data. Audit with
   `scripts/brand-audit.sh` and `grep -R Collabora branding/`.
2. **Do not copy** assets from `browser/branding/themes/collabora-online-brand/`
   into this directory. Recreate them from our own brand kit.
3. Keep a `LICENSE`/`NOTICE` beside any third-party icon we do use.
4. SVG metadata often leaks the designer's machine and the old product name —
   strip it (`svgo --pretty` or hand-clean).
5. Test both light and dark themes, and the compact mobile layout, before sign-off.

## Colour override (optional, later)

Copy the upstream `browser/branding/sass/def/_CO-theme-1.1.scss` into
`overlay/sass/def/_CO-theme-1.1.scss` and change the palette variables at the top.
Do **not** rewrite the whole stylesheet; keep only the lines that differ and let
the rest come from upstream. This is the file to watch when we upgrade the source.
