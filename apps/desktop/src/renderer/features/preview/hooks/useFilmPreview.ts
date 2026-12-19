import { useContext, useEffect, useState, useEffectEvent, useRef } from 'react';
import { FILM_FONTS } from '@linetest/contracts';
import type { FrameViewport } from '@linetest/scene-runtime';
import { SceneBridgeContext } from '../../../shared/state';
import type { RenderedSceneFrame } from './scene-frame-eval';

const fontPattern = new RegExp(
  '(?<![\\w-])(?:' + FILM_FONTS.map((font) => font.id).join('|') + ')(?![\\w-])',
  'i',
);

/** 保留求值结果和点选坐标，只有内置字体帧替换为已绘制的位图，禁止先显示系统回退字。 */
export function useFilmPreview(
  frame: RenderedSceneFrame | undefined,
  view: FrameViewport,
  report: (error: unknown) => void,
  pending: boolean,
) {
  const onError = useEffectEvent(report);
  const tail = useRef(Promise.resolve());
  const bridge = useContext(SceneBridgeContext);
  const svg = frame?.svg && fontPattern.test(frame.svg) ? frame.svg : undefined;
  const [ready, setReady] = useState<{ svg: string; png?: string }>();
  const { aspectRatio, widthPx, heightPx } = view;
  useEffect(() => {
    if (pending || !svg || !bridge) return;
    let active = true;
    // 拖动时最多保留一帧在途，排队时已过期的取帧不再发送。
    tail.current = tail.current.then(async () => {
      if (!active) return;
      try {
        const png = await bridge.renderFilmPreview(svg, aspectRatio);
        if (active) setReady({ svg, png });
      } catch (error) {
        if (active) {
          setReady({ svg });
          onError(error);
        }
      }
    });
    return () => {
      active = false;
    };
  }, [bridge, svg, aspectRatio, pending]);
  if (!frame || !svg) return { rendered: frame, waiting: false };
  if (ready?.svg !== svg) return { rendered: undefined, waiting: true };
  if (!ready.png) return { rendered: undefined, waiting: false };
  const image = `<svg xmlns="http://www.w3.org/2000/svg" width="${widthPx}" height="${heightPx}"><image width="100%" height="100%" href="${ready.png}"/></svg>`;
  return { rendered: { ...frame, svg: image }, waiting: false };
}
