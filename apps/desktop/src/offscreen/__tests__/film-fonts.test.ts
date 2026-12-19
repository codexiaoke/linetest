import { expect, it, vi } from 'vitest';
import { FILM_FONTS } from '@linetest/contracts';
import { ensureFilmFonts, filmFontUrl, usesFilmFont } from '../../renderer/shared/media/film-fonts';

function gate() {
  let resolve: () => void = () => {};
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

it('所有字库和文档排版均就绪后才允许首帧，多个请求共享一次加载', async () => {
  const loading = gate();
  const layout = gate();
  const add = vi.fn();
  const paint = vi.fn();
  vi.stubGlobal('document', {
    baseURI: 'file:///app/renderer/index.html',
    fonts: { add, ready: layout.promise },
  });
  vi.stubGlobal(
    'FontFace',
    class {
      async load() {
        await loading.promise;
        return this;
      }
    },
  );
  try {
    const pending = ensureFilmFonts().then(paint);
    expect(ensureFilmFonts()).toBe(ensureFilmFonts());
    expect(add).not.toHaveBeenCalled();
    loading.resolve();
    await vi.waitFor(() => expect(add).toHaveBeenCalledTimes(FILM_FONTS.length));
    expect(paint).not.toHaveBeenCalled();
    layout.resolve();
    await pending;
    expect(paint).toHaveBeenCalledOnce();
  } finally {
    vi.unstubAllGlobals();
  }
});

it('字库 URL 只接受目录中的完整 ID，拒绝路径、协议、编码和查询串', () => {
  const base = 'file:///app/renderer/index.html';
  for (const { id } of FILM_FONTS) {
    expect(filmFontUrl(id, base)).toBe('file:///app/' + id + '.woff2');
  }
  for (const id of [
    '../config',
    'file:///etc/passwd',
    '%2e%2e%2finter',
    'inter?x',
    'inter#x',
    'inter.woff2',
  ]) {
    expect(() => filmFontUrl(id, base)).toThrow('未知成片字体');
  }
  expect(usesFilmFont('font: 400 48px Inter, sans-serif')).toBe(true);
  expect(usesFilmFont('font-family="inter-display"')).toBe(false);
});
