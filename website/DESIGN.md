# Linetest Website Structure & Design Notes

> Reference layout: `https://t3.codes/`  
> Zero-build static deployment: upload the entire `website/` folder to Cloudflare Pages, Vercel, GitHub Pages, or Nginx.

## Directory Layout

- [index.html](./index.html) — Semantic page skeleton (zero inline CSS/JS blocks).
- `favicon.svg` / `favicon.ico` / `favicon-32x32.png` / `favicon-16x16.png` / `apple-touch-icon.png` — Brand favicon set derived from the official Linetest desktop app icon (`apps/desktop/build/icon.svg`).
- [css/base.css](./css/base.css) — Palette tokens, typography, 60px top nav, language menu, buttons.
- [css/hero.css](./css/hero.css) — Hero spotlight/parallax tiles and 1:1 Linetest desktop workbench (9 element cards, 5-track timeline with multi-take badges & waveforms, authentic Codex conversation stream).
- [css/sections.css](./css/sections.css) — 6-column spotlight capability strip, open-format project tree, final CTA, footer.
- [js/i18n.js](./js/i18n.js) — Bilingual zh/en dictionary + Geo-IP auto language selection (`?lang=` → `localStorage` → `window.__LINETEST_GEO_COUNTRY__` → Cloudflare trace / `ipwho.is` → `navigator.language`).
- [js/stage-canvas.js](./js/stage-canvas.js) — 60fps Canvas 2D engine rendering Hero spotlight grid, 6 parallax tiles, and all 4 scenes of the _Why Pour-Over Coffee Blooms_ demo (steaming-cup intro, CO₂ bubbles rising from the coffee bed, pour-now vs. 30 s bloom split screen with bloom timer, closing frame).
- [js/workbench.js](./js/workbench.js) — OS-aware download routing (macOS / Windows, `?os=` override) with live GitHub Releases (`codexiaoke/linetest`) & star-count hydration (safe static `v0.4.0` fallback), timeline playhead sync, clip seeking, 16:9 ↔ 9:16 reflow, Codex directing replay (`Worked 25m 29s >` + prose + `✓ Applied 11 edits · 57 changes >`), spotlight tracking, and project tree reveal.
