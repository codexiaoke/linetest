import { useEffect, useState, useEffectEvent } from 'react';
import { loadFilmFaces, usesFilmFont } from '../../../shared/media/film-fonts';
import type { RenderedSceneFrame } from './scene-frame-eval';

/** 等待只与字库有关，播放头前进不会取消或重启加载。失败时不交付替代字形。 */
export function useFilmPreview(
  frame: RenderedSceneFrame | undefined,
  report: (error: unknown) => void,
) {
  const onError = useEffectEvent(report);
  const required = !!frame?.svg && usesFilmFont(frame.svg);
  const [faces, setFaces] = useState<FontFace[] | null>();
  useEffect(() => {
    if (!required || faces !== undefined) return;
    let active = true;
    void loadFilmFaces().then(
      (loaded) => {
        if (active) setFaces(loaded);
      },
      (error: unknown) => {
        if (active) {
          setFaces(null);
          onError(error);
        }
      },
    );
    return () => {
      active = false;
    };
  }, [required, faces]);
  return {
    rendered: required && !faces ? undefined : frame,
    waiting: required && faces === undefined,
    faces: faces ?? undefined,
  };
}
