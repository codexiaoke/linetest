import { useEffect, useRef, useState } from 'react';
import {
  prepareWorkScenes,
  type PreparedWorkScenes,
  type ProjectedWork,
} from '@linetest/scene-runtime';
import type { WorkView } from '../../../shared/model';

type Timeline = WorkView['timeline'];
interface Preparation {
  timeline: Timeline;
  pending: Promise<PreparedWorkScenes>;
}

const preparations = new WeakMap<ProjectedWork, Preparation>();

/** 从设置返回时仅复用同一份不可变作品和时间轴，避免重新串行化、排版和深冻结整片。
 * 弱键不延长作品生命周期。失败后允许重试，旧请求不得清掉新时间轴的准备任务。 */
export function prepareProjection(work: ProjectedWork, timeline: Timeline) {
  const previous = preparations.get(work);
  if (previous?.timeline === timeline) return previous.pending;
  const pending = prepareWorkScenes(work, timeline);
  preparations.set(work, { timeline, pending });
  void pending.catch(() => {
    if (preparations.get(work)?.pending === pending) preparations.delete(work);
  });
  return pending;
}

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
    void prepareProjection(work, timeline)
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
