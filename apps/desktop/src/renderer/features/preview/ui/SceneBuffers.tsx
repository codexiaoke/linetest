import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import type { FrameViewport } from '@linetest/scene-runtime';
import { usesFilmFont } from '../../../shared/media/film-fonts';
import { sceneDocument } from '../scene-document';
import type { useSceneFrame } from '../useSceneFrame';
import { FilmBuffer } from './FilmBuffer';
import s from '../PreviewMonitor.module.css';

type Slot = 0 | 1;
type SceneFrame = ReturnType<typeof useSceneFrame>;
interface FrameDocument {
  doc: string;
  faces: FontFace[] | undefined;
  revision: string | undefined;
  view: FrameViewport;
}
interface Buffers {
  front: Slot | 'video';
  docs: readonly [FrameDocument | undefined, FrameDocument | undefined];
  loading: boolean;
}

function replaceBack(buffers: Buffers, next?: FrameDocument): Buffers {
  const { front, docs } = buffers;
  return { front, docs: front === 0 ? [docs[0], next] : [next, docs[1]], loading: Boolean(next) };
}

/** 同一投影内只排一个在途导航，播放期间允许它完成，再追最新帧。
 * 新投影到来时丢弃后台槽，前台只保留已挂载的像素和文档，绝不保存旧场景或交互回调。 */
function useBuffers(frame: SceneFrame, view: FrameViewport, playing: boolean) {
  const { canvas, svg: doc, faces } = frame;
  const revision = frame.scene?.cacheKey;
  const [buffers, setBuffers] = useState<Buffers>(() => ({
    front: canvas ? 'video' : faces ? 1 : 0,
    docs: [canvas ? undefined : { doc, faces, revision, view }, undefined],
    loading: Boolean(faces && !canvas),
  }));
  const { front, docs, loading } = buffers;
  const back = front === 0 ? 1 : 0;
  const showing = front === 'video' ? undefined : docs[front];
  const queued = docs[back];
  useLayoutEffect(() => {
    if (canvas) {
      if (front !== 'video' || loading)
        setBuffers({ front: 'video', docs: [undefined, undefined], loading: false });
      return;
    }
    // 先卸载作废的导航，让迟到的 load 不可能命中新文档的监听器。
    if (queued && (queued.revision !== revision || (loading && !playing && queued.doc !== doc))) {
      setBuffers(replaceBack(buffers));
      return;
    }
    if (!doc || loading || doc === showing?.doc) return;
    if (queued?.doc === doc) {
      setBuffers({ front: back, docs, loading: false });
      return;
    }
    setBuffers(replaceBack(buffers, { doc, faces, revision, view }));
  }, [
    buffers,
    front,
    back,
    docs,
    showing,
    queued,
    loading,
    canvas,
    doc,
    revision,
    faces,
    view,
    playing,
  ]);
  return { buffers, setBuffers, back, showing };
}

interface Props {
  frame: SceneFrame;
  screen: RefObject<HTMLCanvasElement | null>;
  playing: boolean;
  scale: number;
  view: FrameViewport;
  children: ReactNode;
}

/** 顺播像素直接绘制到独立的前台画布。转回合成文档时保留画布，直到后台槽完成绘制。 */
function usePlaybackCanvas({ canvas, evaluated }: SceneFrame, screen: Props['screen']) {
  useLayoutEffect(() => {
    const target = screen.current;
    if (!canvas || !target) return;
    if (target.width !== canvas.width) target.width = canvas.width;
    if (target.height !== canvas.height) target.height = canvas.height;
    target.getContext('2d')?.drawImage(canvas, 0, 0);
    const source = evaluated?.layers[0]?.media?.sourceFrame;
    if (source !== undefined) target.setAttribute('data-source-frame', String(source));
  }, [canvas, evaluated, screen]);
}

/** 前台与当前请求对齐时才挂载命中、框选和引用层。相同文档直接复用，无需重新导航。 */
export function SceneBuffers({ frame, screen, playing, scale, view, children }: Props) {
  const { buffers, setBuffers, back, showing } = useBuffers(frame, view, playing);
  const { front, docs, loading } = buffers;
  const { canvas, svg } = frame;
  usePlaybackCanvas(frame, screen);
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
    const next = docs[slot]?.doc;
    if (playing && (decoded || (next && !/data:image\//i.test(next)))) return commit();
    // 仅为已经加载、但合成回调被节流的文档兜底，不能超时翻到未就绪的空白文档。
    watchdog.current = window.setTimeout(commit, 220);
    raf.current = window.requestAnimationFrame(commit);
  }

  return (
    <>
      {(canvas || front === 'video') && (
        <canvas ref={screen} data-scene-canvas="" aria-label="成片预览" className={s.playback} />
      )}
      {!canvas &&
        ([0, 1] as const).map((slot) => {
          const entry = docs[slot];
          if (!entry) return null;
          const { doc, faces } = entry;
          const isFront = front === slot;
          const props = {
            title: isFront ? '成片预览' : '成片缓冲',
            'data-scene-canvas': isFront ? '' : undefined,
            'aria-hidden': !isFront || undefined,
            tabIndex: -1,
            width: entry.view.widthPx,
            height: entry.view.heightPx,
            style: {
              transform: 'scale(' + scale + ')',
              zIndex: isFront ? 1 : 0,
              visibility: isFront ? 'visible' : 'hidden',
            },
          } as const;
          return faces && usesFilmFont(doc) ? (
            <FilmBuffer
              key={slot}
              {...props}
              faces={faces}
              svg={doc}
              ready={() => loaded(slot, true)}
            />
          ) : (
            <iframe
              key={slot}
              {...props}
              sandbox=""
              srcDoc={sceneDocument(doc)}
              onLoad={() => loaded(slot)}
            />
          );
        })}
      {(canvas || (svg && showing?.doc === svg)) && children}
    </>
  );
}
