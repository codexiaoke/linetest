import type {
  HtmlLayout,
  MotionInspection,
  ResolvedTimeline,
  WorkDocument,
} from '@linetest/contracts';
import type { LayoutIssue } from '@linetest/scene-runtime';
import { prepareOffscreenFrames } from '../../../domains/export/index.js';
import type { FrameInspectorPort, MotionInspectionInput } from '../../../infra/ports.js';
import { frameToSeconds } from '../../session/agent-preview.js';

type Interval = NonNullable<MotionInspection['layoutIssues']>[number];
type NodeBox = HtmlLayout['nodes'][number];

/** 仅保留已收录区间的末帧。到达上限后仍继续延长现有区间，不把后续断开的同类问题并进来。 */
export function layoutIntervals() {
  const layoutIssues: Interval[] = [];
  const last = new Map<string, { frame: number; issue: Interval }>();
  let truncated = false;
  function append(
    clipId: string,
    frame: number,
    time: number,
    { kind, elementIds, message }: LayoutIssue,
  ) {
    const key = JSON.stringify([clipId, kind, elementIds.toSorted()]);
    const prev = last.get(key);
    if (prev && prev.frame >= frame - 1) {
      prev.issue.toSec = time;
      prev.frame = frame;
      return;
    }
    if (layoutIssues.length >= 20) {
      truncated = true;
      return;
    }
    const issue = { clipId, kind, elementIds, message, fromSec: time, toSec: time };
    last.set(key, { frame, issue });
    layoutIssues.push(issue);
  }
  return {
    append,
    result: () => ({ layoutIssues, ...(truncated && { layoutTruncated: true as const }) }),
  };
}

function moved(a: NodeBox, b: NodeBox) {
  const old = a.localBox ?? a,
    current = b.localBox ?? b;
  return (
    old.x !== current.x ||
    old.y !== current.y ||
    old.width !== current.width ||
    old.height !== current.height
  );
}

// 只在本次请求内保留相邻两帧的比较依据。模板缓存与单帧预览不共享扫描状态。
function trackInteraction() {
  let previous = new Map<string, NodeBox>();
  const inputs = new Map<string, number>();
  return (layout: HtmlLayout, time: number): HtmlLayout => {
    const moving: string[] = [];
    for (const node of layout.nodes) {
      const prev = previous.get(node.id);
      if (!prev) continue;
      if (moved(prev, node)) moving.push(node.id);
      if (node.inputRevision !== undefined && prev.inputRevision !== node.inputRevision)
        inputs.set(node.id, time);
    }
    previous = new Map(layout.nodes.map((n) => [n.id, n]));
    for (const [id, at] of inputs) if (time - at > 1.5) inputs.delete(id);
    return { ...layout, scan: { moved: moving, edited: [...inputs.keys()] } };
  };
}

function htmlWindow(work: WorkDocument, timeline: ResolvedTimeline, input: MotionInspectionInput) {
  const html = new Set<string>();
  const overlayClipIds = new Set<string>();
  for (const track of work.tracks)
    for (const clip of track.clips) {
      if (track.kind === 'voice' || track.kind === 'cue') overlayClipIds.add(clip.id);
      const payload = clip.takes.find((t) => t.id === clip.activeTakeId)?.payload;
      if (payload?.kind === 'custom_scene' && payload.runtime === 'html' && !payload.templateId) {
        html.add(clip.id);
        overlayClipIds.add(clip.id);
      }
    }
  const ranges = timeline.clips.filter(
    (c) => html.has(c.clipId) && c.startFrame < input.endFrame && c.endFrame > input.startFrame,
  );
  const { aspectRatio } = input;
  const portrait = aspectRatio === '9:16';
  return {
    ranges,
    view: {
      aspectRatio,
      overlayClipIds,
      widthPx: portrait ? 1080 : 1920,
      heightPx: portrait ? 1920 : 1080,
    },
  };
}

/** 跳变体检只读小图。排版按抽帧同款视口逐帧检查，沿用投影的候选、字幕和片段时钟。 */
export async function scanHtmlLayouts(
  work: WorkDocument,
  timeline: ResolvedTimeline,
  input: MotionInspectionInput,
  { inspector, signal }: { inspector: FrameInspectorPort; signal: AbortSignal },
) {
  const { ranges, view } = htmlWindow(work, timeline, input);
  if (!ranges.length) return;
  const measure = inspector.measureHtml?.bind(inspector);
  if (!measure) throw new Error('离屏体检尚未接通');
  const { directory, stagedSources } = input;
  const scenes = await prepareOffscreenFrames(work, view, signal, { directory, stagedSources });
  const missing = Object.entries(scenes.customSceneErrors)[0];
  if (missing) throw new Error(`自定义画面无法体检（${missing[0]}）：${missing[1]}`);
  const issues = layoutIntervals();
  const tracks = new Map<string, ReturnType<typeof trackInteraction>>();
  const active = (frame: number) => ranges.some((r) => r.startFrame <= frame && frame < r.endFrame);
  let hasInput = false;
  const inspect = (frame: number) => {
    signal.throwIfAborted();
    if (!active(frame)) return [];
    const time = frameToSeconds(frame, work.fps);
    return scenes.inspectHtmlAt(frame, async (id, source, probe) => {
      const layout = await measure(source, view, { ...probe, required: true }, signal);
      if (!layout)
        throw new Error(
          `第 ${frame} 帧的界面没能测量，这次排版检查没做完。稍后对同一段再跑一次 motionCheck；仍然失败就用 atSec 逐帧抽查这一段。`,
        );
      hasInput ||= layout.nodes.some((node) => node.inputRevision !== undefined);
      const track = tracks.get(id) ?? trackInteraction();
      tracks.set(id, track);
      return track(layout, time);
    });
  };
  // 先取一帧作位移参照。仅原生输入需要回看变更，点击历史已在 pointerPath 中。
  await inspect(input.startFrame - 1);
  if (hasInput) {
    tracks.clear();
    const history = Math.ceil((1.5 * work.fps.numerator) / work.fps.denominator) + 1;
    for (let frame = Math.max(0, input.startFrame - history); frame < input.startFrame; frame++)
      await inspect(frame);
  }
  for (let frame = input.startFrame; frame < input.endFrame; frame++) {
    const time = frameToSeconds(frame, work.fps);
    for (const layer of await inspect(frame)) {
      if (layer.opacity <= 0) continue;
      for (const issue of layer.htmlIssues ?? []) issues.append(layer.clipId, frame, time, issue);
    }
  }
  return issues.result();
}
