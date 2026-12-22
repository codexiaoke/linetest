# Linetest Website Structure & Design Notes

> Reference layout: `https://t3.codes/`  
> Zero-build static deployment: upload the entire `website/` folder to Cloudflare Pages, Vercel, GitHub Pages, or Nginx.

## Directory Layout

- [index.html](./index.html) — Semantic page skeleton (zero inline CSS/JS blocks).
- `favicon.svg` / `favicon.ico` / `favicon-32x32.png` / `favicon-16x16.png` / `apple-touch-icon.png` — Brand favicon set derived from the official Linetest desktop app icon (`apps/desktop/build/icon.svg`).
- [css/base.css](./css/base.css) — Palette tokens, typography, 60px top nav, language menu, buttons.
- [css/hero.css](./css/hero.css) — Hero spotlight/parallax tiles and 1:1 Linetest desktop workbench (9 element cards, 5-track timeline with multi-take badges & waveforms, authentic Codex conversation stream).
- [css/templates.css](./css/templates.css) — Responsive template grid, category filters, and preview dialog.
- [css/sections.css](./css/sections.css) — 6-column spotlight capability strip, open-format project tree, final CTA, footer.
- [js/i18n.js](./js/i18n.js) — Bilingual zh/en dictionary + Geo-IP auto language selection (`?lang=` → `localStorage` → `window.__LINETEST_GEO_COUNTRY__` → Cloudflare trace / `ipwho.is` → `navigator.language`).
- [js/templates-data.js](./js/templates-data.js) — Generated, read-only catalog with Chinese copy and relative media paths.
- [js/templates-en.js](./js/templates-en.js) — Handwritten English category labels and template copy keyed by guide ID.
- [js/templates.js](./js/templates.js) — Category filtering, language updates, lazy covers, shared inline player, and modal playback.
- [js/stage-canvas.js](./js/stage-canvas.js) — 60fps Canvas 2D engine rendering Hero spotlight grid, 6 parallax tiles, and all 4 scenes of the _Why Pour-Over Coffee Blooms_ demo (steaming-cup intro, CO₂ bubbles rising from the coffee bed, pour-now vs. 30 s bloom split screen with bloom timer, closing frame).
- [js/workbench.js](./js/workbench.js) — OS-aware download routing (macOS / Windows, `?os=` override) with live GitHub Releases (`codexiaoke/linetest`) & star-count hydration (safe static `v0.9.1` fallback), timeline playhead sync, clip seeking, 16:9 ↔ 9:16 reflow, Codex directing replay (`Worked 25m 29s >` + prose + `✓ Applied 11 edits · 57 changes >`), spotlight tracking, and project tree reveal.

## 真实作品

`#showcase` 位于首屏与模板库之间。两张成片卡片并排展示视频和对话原文，下方整行放改片录屏与说明，窄屏均改为单列。[showcase.css](./css/showcase.css) 沿用全站固定深色，[showcase.js](./js/showcase.js) 让三个播放器互斥播放。视频和同名 JPEG 封面放在 `assets/showcase/`。文案以负责人定稿为准，同步维护 `index.html` 的中文默认值和 `js/i18n.js` 的双语词典。

## Template gallery

The `#templates` section sits between `#showcase` and `#stack`. Hover or focus a card to loop its muted preview. Click or tap to open the full description, video controls, and a link to `#download`. Escape, the backdrop, and the close button return focus to the card. With reduced motion enabled, playback requires pressing Play in the dialog.

From the repository root, run `pnpm website:templates` after changing built-in guides. The [sync script](../scripts/website/sync-website-templates.mjs) reads `apps/desktop/resources/guides/lt-*/SKILL.md`, takes the first level-one heading as the title, and sorts by ID. It uses the preview dimensions recorded in the script for the three guides that omit `aspectRatio` (`lt-afterglow`, `lt-folded-hills`, and `lt-notebook`).

Commit the generated catalog and the copied `assets/templates/<id>/cover.jpg` and `preview.mp4` files. Unchanged files keep their timestamps. Maintain English copy separately in `js/templates-en.js`. The script warns about missing translations and the site falls back to Chinese per field. If the number of templates changes, update the bilingual heading in `js/i18n.js` and its HTML fallback.

To check both languages, serve `website/` locally and visit `/?lang=zh#templates` and `/?lang=en#templates`. Loading the hero alone should request no previews. The published folder needs no Node runtime or build step.
