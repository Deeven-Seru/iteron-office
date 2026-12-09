#!/usr/bin/env node
// Regenerate the raster brand assets from the SVGs in branding/.
//
//   npm i @resvg/resvg-js
//   node scripts/render-icons.mjs
//
// Requires Inter (regular + bold) in FONT_DIR. The wordmark is already
// outlined, so only the copy in the OG/email compositions needs the font.
//
// Outputs (committed):
//   branding/incoming/icons/{icon-192,icon-512,icon-maskable-512,apple-touch-icon}.png
//   branding/incoming/social/{og-image,avatar}.png
//   branding/incoming/email/{email-logo,invoice-logo}.png
// The .ico is built by scripts/make-favicon-ico.py.

import { Resvg } from '@resvg/resvg-js';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'branding/incoming');
const FONT_DIR = process.env.FONT_DIR || '/tmp/opencode/fonts/static';
const TMP = process.env.RENDER_TMP || '/tmp/iteron-render';

const fonts = [
  path.join(FONT_DIR, 'Inter-Regular.ttf'),
  path.join(FONT_DIR, 'Inter-Bold.ttf'),
].filter((f) => fs.existsSync(f));

if (fonts.length < 2) {
  console.error(`render-icons: missing Inter fonts in ${FONT_DIR}`);
  process.exit(1);
}

function render(svg, width, background = 'rgba(0,0,0,0)') {
  const resvg = new Resvg(svg, {
    fitTo: { mode: 'width', value: width },
    font: { fontFiles: fonts, loadSystemFonts: false, defaultFontFamily: 'Inter' },
    background,
    logLevel: 'error',
  });
  return resvg.render().asPng();
}

const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const inner = (p) =>
  read(p)
    .replace(/<\?xml[^>]*\?>/g, '')
    .replace(/^[\s\S]*?<svg[^>]*>/, '')
    .replace(/<\/svg>\s*$/, '');

const markSvg = read('branding/incoming/icons/favicon.svg');
const logoWhite = inner('branding/overlay/images/full-logo-white.svg');
const logoDark = inner('branding/overlay/images/full-logo.svg');

fs.mkdirSync(TMP, { recursive: true });
fs.mkdirSync(path.join(OUT, 'icons'), { recursive: true });
fs.mkdirSync(path.join(OUT, 'social'), { recursive: true });
fs.mkdirSync(path.join(OUT, 'email'), { recursive: true });

// --- icons ---------------------------------------------------------------
for (const size of [16, 32, 48]) {
  fs.writeFileSync(path.join(TMP, `favicon-${size}.png`), render(markSvg, size));
}
fs.writeFileSync(path.join(OUT, 'icons/icon-192.png'), render(markSvg, 192));
fs.writeFileSync(path.join(OUT, 'icons/icon-512.png'), render(markSvg, 512));

// Maskable: pad the 64-unit artboard to 88 units, so the art is ~73% of the
// width and survives the 80% safe-zone crop.
const maskable = markSvg.replace('viewBox="0 0 64 64"', 'viewBox="-12 -12 88 88"');
fs.writeFileSync(
  path.join(OUT, 'icons/icon-maskable-512.png'),
  render(maskable, 512, '#0E0E10'),
);
fs.writeFileSync(
  path.join(OUT, 'icons/apple-touch-icon.png'),
  render(markSvg, 180, '#0E0E10'),
);

// --- open graph (1200x630) ----------------------------------------------
const og = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 630" width="1200" height="630">
  <defs>
    <radialGradient id="og-glow" cx="18%" cy="30%" r="55%">
      <stop offset="0%" stop-color="#FF7A26" stop-opacity="0.20" />
      <stop offset="55%" stop-color="#FF7A26" stop-opacity="0.05" />
      <stop offset="100%" stop-color="#FF7A26" stop-opacity="0" />
    </radialGradient>
    <linearGradient id="og-bar" x1="0%" y1="0%" x2="100%" y2="0%">
      <stop offset="0%" stop-color="#FF9E44" />
      <stop offset="50%" stop-color="#FF7A26" />
      <stop offset="100%" stop-color="#F2560D" />
    </linearGradient>
  </defs>
  <rect width="1200" height="630" fill="#0E0E10" />
  <rect width="1200" height="630" fill="url(#og-glow)" />
  <rect x="80" y="92" width="72" height="6" rx="3" fill="url(#og-bar)" />
  <g transform="translate(80 150) scale(0.95)">${logoWhite}</g>
  <text x="80" y="486" font-family="Inter" font-size="44" font-weight="700"
        fill="#F4F5F7">Your office, in the browser.</text>
  <text x="80" y="536" font-family="Inter" font-size="24" font-weight="400"
        fill="#A7ABB6">Documents · Spreadsheets · Presentations — open, edit and share from any device.</text>
  <rect x="0" y="622" width="1200" height="8" fill="url(#og-bar)" />
</svg>`;
fs.writeFileSync(path.join(OUT, 'social/og-image.png'), render(og, 1200, '#0E0E10'));

// --- social avatar (1024x1024) ------------------------------------------
const avatar = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024">
  <defs>
    <radialGradient id="av-glow" cx="50%" cy="46%" r="46%">
      <stop offset="0%" stop-color="#FF7A26" stop-opacity="0.28" />
      <stop offset="60%" stop-color="#FF7A26" stop-opacity="0.06" />
      <stop offset="100%" stop-color="#FF7A26" stop-opacity="0" />
    </radialGradient>
  </defs>
  <rect width="1024" height="1024" fill="#0E0E10" />
  <rect width="1024" height="1024" fill="url(#av-glow)" />
  <g transform="translate(192 192) scale(10)">${inner('branding/incoming/icons/favicon.svg')}</g>
</svg>`;
fs.writeFileSync(path.join(OUT, 'social/avatar.png'), render(avatar, 1024, '#0E0E10'));

// --- email / invoice logos on white -------------------------------------
const email = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 160" width="600" height="160">
  <rect width="600" height="160" fill="#FFFFFF" />
  <g transform="translate(120 8) scale(0.5625)">${logoDark}</g>
</svg>`;
fs.writeFileSync(path.join(OUT, 'email/email-logo.png'), render(email, 600, '#FFFFFF'));

const invoice = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 160" width="600" height="160">
  <rect width="600" height="160" fill="#FFFFFF" />
  <g transform="translate(150 16) scale(0.46875)">${logoDark}</g>
</svg>`;
fs.writeFileSync(path.join(OUT, 'email/invoice-logo.png'), render(invoice, 600, '#FFFFFF'));

console.log('render-icons: wrote icons, og-image, avatar and email logos');
