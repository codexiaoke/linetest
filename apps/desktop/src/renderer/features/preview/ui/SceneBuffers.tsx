import { useLayoutEffect, useRef, useState } from 'react';
import { usesFilmFont } from '../../../shared/media/film-fonts';
import type { viewport } from '../../../shared/model';
import { sceneDocument } from '../scene-document';
import { FilmBuffer } from './FilmBuffer';

type Slot = 0 | 1;
interface Buffers {
  front: Slot;
  docs: readonly [string | undefined, string | undefined];
  loading: boolean;
}

/**
 * 始终只更新后台槽，前台留到新文档就绪。
 * 只保留一个在途导航，加载期间更新的播放头由最新 props 表示，不把中间帧排入队列。
 */
export function SceneBuffers({
  doc,
  faces,
  playing,
  scale,
  view,
}: {
  doc: string;
  faces: FontFace[] | undefined;
  playing: boolean;
  scale: number;
  view: ReturnType<typeof viewport>;
}) {
  const [buffers, setBuffers] = useState<Buffers>(() => ({
    front: faces ? 1 : 0,
    docs: [doc, undefined],
    loading: Boolean(faces),
  }));
  const { front, docs, loading } = buffers;
  const back = front === 0 ? 1 : 0;
  useLayoutEffect(() => {
    if (loading || doc === docs[front]) return;
    if (docs[back] === doc) {
      setBuffers({ front: back, docs, loading: false });
      return;
    }
    setBuffers({ front, docs: back === 0 ? [doc, docs[1]] : [docs[0], doc], loading: true });
  }, [front, back, docs, loading, doc]);

  const raf = useRef<number | undefined>(undefined);
  const watchdog = useRef<number | undefined>(undefined);
  useLayoutEffect(() => {
    return () => {
      window.clearTimeout(watchdog.current);
      if (raf.current !== undefined) window.cancelAnimationFrame(raf.current);
      raf.current = undefined;
    };
  }, [buffers]);

  function loaded(slot: Slot, decoded = false) {
    if (slot !== back || !loading || raf.current !== undefined) return;
    const commit = () => {
      setBuffers((current) =>
        current === buffers ? { front: back, docs, loading: false } : current,
      );
    };
    // 字体槽已等待位图解码。顺播时直接切换，普通文档的 load 仍不能替代位图解码。
    const next = docs[slot];
    if (playing && (decoded || (next && !/data:image\//i.test(next)))) return commit();
    // 仅为已经加载、但合成回调被节流的文档兜底，不能超时翻到未就绪的空白文档。
    watchdog.current = window.setTimeout(commit, 220);
    raf.current = window.requestAnimationFrame(commit);
  }

  return ([0, 1] as const).map((slot) => {
    if (docs[slot] === undefined) return null;
    const isFront = front === slot;
    const props = {
      title: isFront ? '成片预览' : '成片缓冲',
      'data-scene-canvas': isFront ? '' : undefined,
      'aria-hidden': !isFront || undefined,
      tabIndex: -1,
      width: view.widthPx,
      height: view.heightPx,
      style: {
        transform: 'scale(' + scale + ')',
        zIndex: isFront ? 1 : 0,
        visibility: isFront ? 'visible' : 'hidden',
      },
    } as const;
    return faces && usesFilmFont(docs[slot]) ? (
      <FilmBuffer
        key={slot}
        {...props}
        faces={faces}
        svg={docs[slot]}
        ready={() => loaded(slot, true)}
      />
    ) : (
      <iframe
        key={slot}
        {...props}
        sandbox=""
        srcDoc={sceneDocument(docs[slot])}
        onLoad={() => loaded(slot)}
      />
    );
  });
}
