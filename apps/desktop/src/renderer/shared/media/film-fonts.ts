import { FILM_FONTS } from '@linetest/contracts';

let loading: Promise<FontFace[]> | undefined;
let registration: Promise<void> | undefined;

/** 只从随包目录构造 URL，作品提供的族名或路径不能参与寻址。 */
export function filmFontUrl(id: string, base: string) {
  const font = FILM_FONTS.find((entry) => entry.id === id);
  if (!font) throw new Error('未知成片字体');
  return new URL('../' + font.id + '.woff2', base).href;
}

/** 同窗的预览槽共享解码结果。加载本身不向工作台的字体集合注册。 */
export function loadFilmFaces() {
  return (loading ??= Promise.all(
    FILM_FONTS.map(({ id, weight }) =>
      new FontFace(id, 'url("' + filmFontUrl(id, document.baseURI) + '")', { weight }).load(),
    ),
  ));
}

/** 画布代码能动态选字，执行前须注册完整目录并等排版结束。 */
export function ensureFilmFonts(): Promise<void> {
  return (registration ??= loadFilmFaces().then(async (faces) => {
    for (const face of faces) document.fonts.add(face);
    await document.fonts.ready;
  }));
}

const fontPattern = new RegExp(
  '(?<![\\w-])(?:' + FILM_FONTS.map((font) => font.id).join('|') + ')(?![\\w-])',
  'i',
);

export function usesFilmFont(svg: string) {
  return fontPattern.test(svg);
}
