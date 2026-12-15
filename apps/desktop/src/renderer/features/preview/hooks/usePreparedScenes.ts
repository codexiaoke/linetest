import { useEffect, useRef, useState } from 'react';
import {
  prepareWorkScenes,
  type PreparedWorkScenes,
  type ProjectedWork,
} from '@linetest/scene-runtime';
import type { WorkView } from '../../../shared/model';

/** 场景只属于生成它的作品投影。接受修改后，旧场景的暂存路径不能交给正式作品的源码桥。 */
export function usePreparedScenes(
  work: ProjectedWork,
  timeline: WorkView['timeline'],
  report: (e: unknown) => void,
) {
  const version = useRef(0);
  const [result, setResult] = useState<{
    work: ProjectedWork;
    timeline: WorkView['timeline'];
    scene: PreparedWorkScenes | null;
  }>();
  useEffect(() => {
    const current = ++version.current;
    void prepareWorkScenes(work, timeline)
      .then((scene) => {
        if (current === version.current) setResult({ work, timeline, scene });
      })
      .catch((e) => {
        if (current === version.current) {
          setResult({ work, timeline, scene: null });
          report(e);
        }
      });
    return () => {
      version.current = current + 1;
    };
  }, [work, timeline, report]);
  return result?.work === work && result.timeline === timeline ? result : undefined;
}
