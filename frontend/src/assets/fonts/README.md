# Bundled fonts

Two families, both under the [SIL Open Font License 1.1](https://scripts.sil.org/OFL) (full text
in `OFL-Public-Sans.txt` and `OFL-DM-Serif-Display.txt`, which the license requires be shipped
alongside the font files):

| Family | Files | Notes |
|---|---|---|
| [Public Sans](https://public-sans.digital.gov/) | `public-sans-latin-wght-normal.woff2`, `public-sans-latin-ext-wght-normal.woff2` | Variable weight (100–900), normal style only |
| [DM Serif Display](https://fonts.google.com/specimen/DM+Serif+Display) | `dm-serif-display-latin-400-normal.woff2`, `dm-serif-display-latin-ext-400-normal.woff2` | Single weight (400), normal style only |

They're vendored on purpose rather than fetched at runtime or added as an npm dependency:
RepoCafé makes no network calls, and a desktop app shouldn't need the internet to render its own
UI. `fonts.css` declares them and is imported from `frontend/src/main.js`; Vite fingerprints and
copies the `.woff2` files into `frontend/dist` at build time.

Italic and the other subsets (vietnamese) are intentionally left out — the UI never asks for them.

## Refreshing them

The files came from the [Fontsource](https://fontsource.org/) packages, which repackage the
upstream Google Fonts releases as plain `.woff2` (no dependency is added to this project — the
files are just copied in):

```bash
npm pack @fontsource-variable/public-sans @fontsource/dm-serif-display
# then copy, from the extracted tarballs:
#   @fontsource-variable/public-sans → files/public-sans-{latin,latin-ext}-wght-normal.woff2
#   @fontsource/dm-serif-display     → files/dm-serif-display-{latin,latin-ext}-400-normal.woff2
# and each package's LICENSE, into this folder.
```

The `unicode-range` values in `fonts.css` come from each package's `unicode.json` (they're
Google's own subset boundaries); if a refresh changes them, copy the new ones over.
