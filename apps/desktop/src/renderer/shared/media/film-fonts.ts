import { FILM_FONTS } from '@linetest/contracts';

let loading: Promise<void> | undefined;

/** 代码画面可动态选字，不能仅扫描当前帧 HTML。每个窗口只解码一次，失败时禁止带着系统替代字出帧。 */
export function ensureFilmFonts(): Promise<void> {
  return (loading ??= loadFilmFonts());
}

async function loadFilmFonts() {
  const faces = await Promise.all(
    FILM_FONTS.map(async ({ id, weight }) => {
      const url = new URL('../' + id + '.woff2', document.baseURI);
      return new FontFace(id, 'url("' + url.href + '")', { weight }).load();
    }),
  );
  for (const face of faces) document.fonts.add(face);
  await document.fonts.ready;
}
