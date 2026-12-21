import type { HtmlLayout } from '@linetest/contracts';
import { useContext, useEffect, useMemo, useState } from 'react';
import {
  htmlPlaybackLayoutKey,
  type EvaluatedFrame,
  type FrameViewport,
  type ProjectedWork,
} from '@linetest/scene-runtime';
import { SceneBridgeContext } from '../../../shared/state';

interface HtmlProbeItem {
  clipId: string;
  takeId: string;
  scope: string;
  input: string;
  key: string;
}

type LayoutEntry = readonly [string, HtmlLayout | null];

function collectHtmlProbes(
  work: ProjectedWork,
  evaluated: EvaluatedFrame | undefined,
  viewport: FrameViewport,
): HtmlProbeItem[] {
  return (
    evaluated?.layers.flatMap(({ clipId, htmlProbe }) => {
      if (!htmlProbe?.required && !htmlProbe?.arrival) return [];
      // 对比窗的 work 已指向该窗候选，不能用作品默认采用的版本代测。
      const takeId = work.tracks.flatMap((t) => t.clips).find((c) => c.id === clipId)?.activeTakeId;
      if (!takeId) return [];
      const scope = JSON.stringify([
        clipId,
        takeId,
        viewport.aspectRatio,
        viewport.widthPx,
        viewport.heightPx,
      ]);
      const input = htmlPlaybackLayoutKey(htmlProbe);
      return [{ clipId, takeId, scope, input, key: scope + input }];
    }) ?? []
  );
}

async function digestHex(input: string): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** 测量当前帧中声明了 `htmlProbe` 的自定义 HTML 场景，并按单片段净化布局键缓存。 */
export function useHtmlLayoutProbes({
  work,
  evaluated,
  frame,
  viewport,
}: {
  work: ProjectedWork;
  evaluated: EvaluatedFrame | undefined;
  frame: number;
  viewport: FrameViewport;
}) {
  const bridge = useContext(SceneBridgeContext);
  const probes = useMemo(
    () => collectHtmlProbes(work, evaluated, viewport),
    [work, evaluated, viewport],
  );
  const [measured, setMeasured] = useState<{
    bridge: typeof bridge;
    entries: ReadonlyMap<string, LayoutEntry>;
  }>();
  // 每个片段按自己的净化布局命中。叠加层加入、移除或变化时，不必为未变的图层重新算摘要。
  const cached = measured?.bridge === bridge ? measured?.entries : undefined;
  const layouts = useMemo(() => {
    if (!probes.length || !cached) return undefined;
    const entries: LayoutEntry[] = [];
    for (const { key } of probes) {
      const hit = cached.get(key);
      if (!hit) return undefined;
      entries.push(hit);
    }
    return entries;
  }, [probes, cached]);
  const measuring = Boolean(probes.length && !layouts);

  useEffect(() => {
    if (!measuring) return;
    let active = true;
    void Promise.all(
      probes.map(async ({ clipId, takeId, scope, input, key }) => {
        const hit = cached?.get(key);
        if (hit) return [key, hit] as const;
        try {
          const digest = await digestHex(input);
          if (!active || !bridge) return [key, [clipId, null]] as const;
          const layout = await bridge.readHtmlLayout(scope + digest, {
            clipId,
            takeId,
            frameIndex: frame,
            digest,
          });
          return [key, [clipId, layout]] as const;
        } catch {
          // 摘要计算或桥接失败时按测量不可用处理，避免一直保留上一帧。
          return [key, [clipId, null]] as const;
        }
      }),
    ).then((entries) => {
      if (active) setMeasured({ bridge, entries: new Map(entries) });
    });
    return () => {
      active = false;
    };
  }, [bridge, probes, measuring, frame, cached]);

  return { layouts, measuring };
}
