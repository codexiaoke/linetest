import { useEffect, useRef, useState } from 'react';
import {
  prepareWorkScenes,
  type PreparedWorkScenes,
  type ProjectedWork,
} from '@linetest/scene-runtime';
import type { WorkView } from './workbench-model';
/** 只交付与当前投影相匹配的准备结果。切换作品、候选或卸载时使未完成的版本失效。 */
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
