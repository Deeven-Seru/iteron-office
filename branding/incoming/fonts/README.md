# Fonts

Installed from the Iteron kit:

```
Inter[opsz,wght].ttf          variable, SIL OFL (100–900, optical 14–32)
JetBrainsMono-Regular.ttf     SIL OFL
JetBrainsMono-Medium.ttf      SIL OFL
OFL-Inter.txt
OFL-JetBrainsMono.txt
```

Use `Inter` 400/500/600/700 for UI and the wordmark, `JetBrains Mono` 400/500 for
formulas and code. Both families are OFL, so bundling and self-hosting are
allowed; keep the `OFL-*.txt` files alongside them and credit the families on the
notices page. Do not rename the fonts.

The wordmark inside the logo SVGs is **outlined**, so the editor and marketing
surfaces do not need the font installed to display the logo. The font is only
needed for live text in the SaaS app and for regenerating the social/OG images
(`scripts/render-icons.mjs`; it needs static `Inter-Regular.ttf` and
`Inter-Bold.ttf`, which you can export from the variable font with fontTools).
