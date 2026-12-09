# Third-party notices and MPL compliance

This file is a working template, not legal advice. Have counsel review before
launch, especially if we ship an on-prem edition.

## 1. What we are building on

| Component | Upstream | License | How we use it |
|---|---|---|---|
| Collabora Online (`coolwsd`, `browser`, `kit`) | `CollaboraOnline/online` | **MPL-2.0** | Modified source; built into our image |
| Collabora Office / LibreOffice engine (`engine/`) | LibreOffice / Collabora | **MPL-2.0** and **LGPL-3.0** (per directory) | Built from source or prebuilt engine assets |
| Upstream branding theme | `browser/branding` | **Apache-2.0** | Replaced by our overlay |
| Our SaaS app, overlay, infra | us | proprietary (or our chosen license) | product |

The `engine/COPYING`, `engine/COPYING.MPL`, `engine/COPYING.LGPL`, and
`browser/LICENSE` files are authoritative. Third-party libraries, fonts,
dictionaries, templates, and icons have their own licenses; see
`THIRDPARTYLICENSES` and `CODA-THIRDPARTYLICENSES.html` in the source tree.

## 2. MPL-2.0 obligations

MPL is **file-level** copyleft:

- We may keep our own files proprietary.
- If we distribute the covered software in **executable form**, we must make the
  **source code of the MPL-covered files** available, including our modifications,
  under MPL-2.0.
- We must not remove copyright, license, or attribution notices.
- Larger works may be distributed under other terms, provided the MPL files stay
  MPL.

**SaaS-only use** is generally not "distribution" under MPL, so publishing is not
strictly triggered. We publish anyway because:

1. It removes ambiguity if we later sell an on-prem/self-hosted edition.
2. It protects us if a customer mirrors the image.
3. It is the honest thing to do for a product built on community work.

### Our compliance commitment

- Public source mirror: `<TODO: URL>` (our fork, including brand patches).
- Each release tag corresponds to an image tag and a `SOURCE_REF` in
  `build/pin.env`.
- Written offer / source link in the product's About dialog and on the website.
- We do **not** ship `code-brand`, `collabora-online-brand`, or any Collabora
  binary package.

## 3. LGPL-3.0 (engine directories)

Some engine directories are LGPL-3.0. For SaaS this is not triggered. If we ever
distribute the engine binaries:

- Provide the corresponding source.
- Allow replacement/relinking of the LGPL components (dynamic linking, or object
  files + a relink mechanism).
- Keep notices intact.

## 4. Trademarks

- "Collabora", "Collabora Online", "Collabora Office", "CODE", the Collabora
  logo, and the Nextcloud name/logo are **not** licensed by MPL/Apache.
- They must not appear in our product name, UI, domain, app icons, marketing,
  package names, or metadata.
- We may make **factual, nominative** statements such as "built on the
  LibreOffice engine" or "compatible with Microsoft Office formats", but not
  imply endorsement or affiliation.
- Run a trademark search for our chosen name before launch.

## 5. Fonts, icons, templates

The image bundles fonts (Noto CJK, WQY, Droid fallback) and icon sets. Most are
OFL/Apache, but **verify each**:

- Generate an SBOM: `scripts/create-sbom.py` in the source tree, or
  `syft dir:/opt/collaboraoffice`.
- Include OFL/Apache notices on a public "Third-party notices" page.
- Do not bundle fonts whose license forbids redistribution or requires a
  different name (some reserve the font name).
- Welcome slideshow and templates may carry their own licenses.

## 6. Customer-facing notices page (checklist)

- [ ] Product name and version.
- [ ] "Built on Collabora Online / LibreOffice, licensed under MPL-2.0."
- [ ] Link to our source mirror and this release's tag.
- [ ] Full MPL-2.0 text.
- [ ] Full LGPL-3.0 text (if engine binaries are distributed).
- [ ] Apache-2.0 text for the branding theme.
- [ ] Third-party library notices (generated SBOM).
- [ ] Font notices.
- [ ] "Collabora and Nextcloud are trademarks of their respective owners. We are
      not affiliated with or endorsed by them."

## 7. Release checklist

- [ ] `SOURCE_REF` pinned and recorded in image labels.
- [ ] Source mirror pushed with the matching tag.
- [ ] `NOTICES.md` / notices page regenerated.
- [ ] SBOM attached to the release.
- [ ] `scripts/brand-audit.sh` report reviewed; no unexplained hits.
- [ ] No `code-brand`/`collabora-online-brand` packages in the image
      (`docker run --rm IMAGE dpkg -l | grep -i collabora` should be empty of
      brand packages; the engine package names may still say `collaboraoffice`).
- [ ] Legal sign-off recorded.
