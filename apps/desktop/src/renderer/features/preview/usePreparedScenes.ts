import { useEffect, useRef, useState } from 'react';
import {
  prepareWorkScenes,
  type PreparedWorkScenes,
  type ProjectedWork,
} from '@linetest/scene-runtime';
import type { WorkView } from '../../shared/model/workbench-view';
/** 同一作品异步重算画面期间保留上一帧已就绪缓存，避免试看或调参切换瞬间闪白及取消中的 iframe 导航竞态。 */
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
  return result?.work.metadata.id === work.metadata.id ? result : undefined;
}
