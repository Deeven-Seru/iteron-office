# Asset request

Drop files into **`branding/incoming/`** (folders are already created). You can
also paste a link to a Drive/Dropbox folder — I'll pull what I need.

Priority: **P0** = blocks a branded build. **P1** = blocks public launch.
**P2** = later / optional.

> **Status (2026-12-09):** the supplied Iteron kit is installed and validated.
> All P0 assets plus the P1 icons, OG image, avatar and email logos are in place;
> see `branding/incoming/MANIFEST.md` for what was received vs generated.
> Still outstanding: the **real domain**, **legal entity**, and screenshots.

> If you don't have finished assets: give me the **product name**, **two colours**
> and a **font preference**, and I'll generate a coherent first-pass set
> (logo, favicons, PWA icons, palette) that we can refine.

---

## P0 — needed to build a branded editor image

| # | Asset | Format / spec | Destination |
|---|---|---|---|
| 1 | Logo mark (icon only) | SVG, square viewBox (512×512), transparent, no text | `branding/incoming/logo/logo-mark.svg` |
| 2 | Primary logo (mark + wordmark) | SVG, horizontal, ~600×250 or wider, transparent | `branding/incoming/logo/logo-primary.svg` |
| 3 | White logo | SVG, same as #2, all-white for dark backgrounds | `branding/incoming/logo/logo-white.svg` |
| 4 | Black/mono logo | SVG, one-colour for print/light | `branding/incoming/logo/logo-black.svg` |
| 5 | Wordmark only | SVG, text-only lockup | `branding/incoming/logo/wordmark.svg` |
| 6 | Toolbar logo | SVG, 30×30, reads at tiny size | `branding/overlay/images/toolbar-bg-logo.svg` |
| 7 | Notebookbar logo | SVG, 30×30 | `branding/overlay/images/toolbar-bg-logo-notebookbar.svg` |
| 8 | Compact tile — text | SVG, 48×48 | `branding/overlay/images/compact-logo-text.svg` |
| 9 | Compact tile — spreadsheet | SVG, 48×48 | `branding/overlay/images/compact-logo-spreadsheet.svg` |
| 10 | Compact tile — presentation | SVG, 48×48 | `branding/overlay/images/compact-logo-presentation.svg` |
| 11 | Compact tile — drawing | SVG, 48×48 | `branding/overlay/images/compact-logo-drawing.svg` |
| 12 | Full logo — light | SVG, ~600×250, dark text on transparent | `branding/overlay/images/full-logo.svg` |
| 13 | Full logo — dark | SVG, ~600×250, white text on transparent | `branding/overlay/images/full-logo-white.svg` |
| 14 | Favicon | `.ico` (16/32/48) + `favicon.svg` | `branding/incoming/icons/` |
| 15 | Colour palette | Hex values + intended role | `branding/incoming/palette/palette.md` |
| 16 | Typography | Font names + WOFF2/TTF files + license | `branding/incoming/fonts/` |

Notes for #6–#13: these **must keep the exact filenames** above. The build's
`brand.sh --overlay` looks them up by name. #1–#5 and #14–#16 are source assets;
I'll derive the rest.

## P1 — needed for the SaaS app and public launch

| # | Asset | Format / spec | Destination |
|---|---|---|---|
| 17 | PWA icon 192 | PNG, 192×192 | `branding/incoming/icons/icon-192.png` |
| 18 | PWA icon 512 | PNG, 512×512 | `branding/incoming/icons/icon-512.png` |
| 19 | Maskable icon | PNG, 512×512, 80% safe zone | `branding/incoming/icons/icon-maskable-512.png` |
| 20 | Apple touch icon | PNG, 180×180, no transparency | `branding/incoming/icons/apple-touch-icon.png` |
| 21 | Open Graph image | PNG/JPG, 1200×630 | `branding/incoming/social/og-image.png` |
| 22 | Social avatar | PNG, 1024×1024 | `branding/incoming/social/avatar.png` |
| 23 | Email header logo | PNG (2×), ~300×80, works on white | `branding/incoming/email/email-logo.png` |
| 24 | Invoice/receipt logo | PNG/SVG, works on white | `branding/incoming/email/invoice-logo.png` |
| 25 | Landing screenshots | PNG 2×, 3–5 key screens (editor, dashboard, sharing) | `branding/incoming/screens/` |
| 26 | Short product description | 1 sentence + 1 paragraph | `branding/incoming/copy/description.md` |
| 27 | Tagline | ≤ 60 characters | `branding/incoming/copy/tagline.txt` |

## P2 — later / optional

- Welcome slideshow illustration or replacement `.odp` (otherwise I disable it).
- Document-template thumbnails (letter, invoice, deck, budget).
- Brand guidelines PDF (clear space, minimum size, do/don't).
- Demo video / animated hero.
- Localised logos (if the wordmark is language-specific).
- Light/dark email header variants.

## Copy and legal inputs (text, not files)

| Item | Example | Why |
|---|---|---|
| Exact product name + casing | `Acme Office` | title bar, about box, metadata |
| Legal entity | `Acme Labs Ltd` | copyright, invoices |
| Copyright line | `© 2026 Acme Labs Ltd` | about box, footer |
| Registered address | — | invoices, DPA |
| VAT/tax ID | — | EU invoices |
| Website URL | `https://acme.example` | about/marketing |
| Support URL / email | `https://acme.example/support` | Help menu |
| Privacy / Terms / DPA URLs | — | signup, editor links |
| Status page URL | — | incident comms |
| Role emails | `support@`, `privacy@`, `billing@`, `security@` | operations |
| Trademark clearance | confirmation | name safety |
| Preferred domain layout | `app.` / `edit.` / `api.` | config |

## Technical accounts (not design assets)

- Domain registrar + DNS access (or a delegated subdomain).
- GitHub org/repo + GHCR permission.
- Hetzner (or AWS/GCP) account with permission to create servers, buckets,
  Postgres, Redis, load balancer.
- Stripe/Paddle test account.
- SMTP/transactional email account + DNS records (SPF, DKIM, DMARC).
- OAuth apps if we offer "Sign in with Google/Microsoft".
- Optional: Sentry, Grafana Cloud, Cloudflare.

## What I can generate myself once I have the above

- Rasterise the SVG mark into favicon, PWA, Apple-touch and social sizes
  (Pillow is available; I'll add `cairosvg` if needed).
- Derive the 8 editor theme files from the source logo set, keeping the exact
  names and safe areas.
- Produce a `palette.css` with CSS variables and light/dark tokens.
- Fill `brand.config.json`, render the overlay, and run the brand audit.
