import { expect, it, vi } from 'vitest';
import { FILM_FONTS } from '@linetest/contracts';
import { ensureFilmFonts } from '../../renderer/shared/media/film-fonts';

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
