import {
  AUTO_PLACEMENT_NOTE,
  isNewsProductOverlayId,
  isOverlayTemplateId,
  overlayPlacements,
  type SceneBranches,
  type WorkCommand,
} from '@linetest/contracts';
import { chooseOverlayPlacement, resolveTimeline, type OverlaySample } from '@linetest/core';
import {
  evalFrame,
  newsProductOverlayLayout,
  type PreparedWorkScenes,
} from '@linetest/scene-runtime';
import {
  type compositionAudit,
  compositionSnapshot,
  prepareLayoutAudit,
  overlaySamples,
  type CompositionSource,
} from './composition-audit.js';
import { loadCompiledCustomScene } from '../../../infra/media/custom-scene-compiler.js';
import type { WorkEditorReadPort } from '../../../infra/editor-ports.js';

type Receipt = NonNullable<
  ReturnType<typeof SceneBranches.template.output.parse>['placements']
>[number];
/** 显式位置以校验前的参数为准，Zod 补齐后的默认值不能视为导演指定。 */
export type PlacementRequests = Map<
  string,
  { compiled: string; explicit: boolean; placementOptions?: readonly string[] }
>;

function placementTargets(commands: readonly WorkCommand[], requests: PlacementRequests) {
  return commands.flatMap((cmd) => {
    if (cmd.type !== 'add_clip' && cmd.type !== 'add_take') return [];
    const clipId = cmd.type === 'add_clip' ? cmd.clip.id : cmd.clipId;
    const payload = cmd.type === 'add_clip' ? cmd.clip.takes[0]?.payload : cmd.take.payload;
    if (payload?.kind !== 'custom_scene' || !payload.templateId) return [];
    const request = requests.get(payload.path);
    const placement = payload.props.placement;
    if (!request || typeof placement !== 'string') return [];
    const fallbackOptions = isOverlayTemplateId(payload.templateId)
      ? overlayPlacements(payload.templateId)
      : [];
    const options = request.explicit ? [placement] : (request.placementOptions ?? fallbackOptions);
    if (!options.length) return [];
    return [{ clipId, payload, placement, options, explicit: request.explicit }];
  });
}

function defaultPlacement({
  clipId,
  placement,
  explicit,
}: {
  clipId: string;
  placement: string;
  explicit: boolean;
}): Receipt {
  return {
    clipId,
    placement,
    mode: explicit ? 'explicit' : 'default',
    warnings: [
      explicit
        ? '下层没有可用的构图数据，已保留指定位置'
        : '下层没有可用的构图数据，已保留模板默认位置',
    ],
  };
}

interface MeasureCandidateInput {
  readonly prepared: PreparedWorkScenes;
  readonly audit: ReturnType<typeof compositionAudit>;
  readonly sources: Record<string, string>;
  readonly clipId: string;
  readonly placement: string;
  readonly signal?: AbortSignal | undefined;
}

function measureCandidate(input: MeasureCandidateInput) {
  const { prepared, audit, sources, clipId, placement, signal } = input;
  const samples: OverlaySample[] = [];
  const warnings = new Map<string, string>();
  const clip = prepared.clips.find((c) => c.id === clipId);
  if (!clip || clip.payload.kind !== 'custom_scene') return { placement, samples, warnings };
  // 准备态已经代入作品变量。位置改变时须用与成片相同的算法重算双画幅占用框。
  const { templateId } = clip.payload;
  const props = { ...clip.payload.props, placement };
  if (templateId && isNewsProductOverlayId(templateId))
    Object.assign(props, { preparedLayouts: newsProductOverlayLayout(templateId, props) });
  const candidate = { ...clip, payload: { ...clip.payload, props } };
  const view = { ...prepared, clips: prepared.clips.map((c) => (c === clip ? candidate : c)) };
  const { aspectRatio } = prepared;
  const portrait = aspectRatio === '9:16';
  const viewport = {
    aspectRatio,
    widthPx: portrait ? 1080 : 1920,
    heightPx: portrait ? 1920 : 1080,
  };
  for (const index of overlaySamples(clip, prepared.fps)) {
    signal?.throwIfAborted();
    const frame = evalFrame(view, index, viewport, {}, sources);
    const issues = audit.inspect(frame, {
      compositionOnly: true,
      measure(id, sample) {
        if (id === clipId) samples.push(sample);
      },
    });
    for (const issue of issues) {
      if (issue.elementIds[0] === clipId && !warnings.has(issue.kind))
        warnings.set(issue.kind, issue.message);
    }
  }
  return { placement, samples, warnings };
}

function loadOverlaySceneSources(
  directory: string,
  prepared: PreparedWorkScenes,
  requests: PlacementRequests,
): Record<string, string> {
  const sources: Record<string, string> = Object.create(null);
  for (const { payload: p } of prepared.clips) {
    if (p.kind !== 'custom_scene' || p.path in sources) continue;
    const compiled = requests.get(p.path)?.compiled;
    if (compiled) {
      sources[p.path] = compiled;
      continue;
    }
    if (p.path.startsWith('scenes/.staging/')) continue;
    try {
      sources[p.path] = loadCompiledCustomScene(directory, p.path, p.runtime);
    } catch {
      // 缺失的旧画面无法确定底板遮蔽，保守保留下层检测框，损坏详情由预检报告。
    }
  }
  return sources;
}

/** `placeOverlays` 可选上下文。 */
export interface PlaceOverlaysOptions {
  readonly analysis?: CompositionSource | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly base?: WorkEditorReadPort['repo']['work'] | undefined;
}

/** 只在尚未交给修改卡的命令副本中固化位置。Vlog 同批的镜头、转场和模板一起投影，音频草稿不参与。 */
export async function placeOverlays(
  editor: WorkEditorReadPort,
  commands: readonly WorkCommand[],
  requests: PlacementRequests,
  options: PlaceOverlaysOptions = {},
): Promise<Receipt[]> {
  const { analysis, signal, base = editor.repo.work } = options;
  const targets = placementTargets(commands, requests);
  if (!targets.length) return [];
  const accepted = editor.repo.work;
  const snapshot = compositionSnapshot(base, analysis);
  if (!snapshot.size) return targets.map(defaultPlacement);
  const visual = commands.filter((c) => {
    if (c.type === 'add_track') return c.track.kind !== 'audio';
    if (c.type === 'add_clip') {
      const p = c.clip.takes[0]?.payload;
      return p?.kind !== 'media' || p.stream !== 'audio';
    }
    return c.type === 'add_transition' || c.type === 'add_take' || c.type === 'switch_take';
  });
  const work = editor.domain.apply(base, visual);
  const { prepared, audit } = await prepareLayoutAudit(work, resolveTimeline(work), {
    directory: editor.repo.directory,
    sources: snapshot,
    signal,
  });
  signal?.throwIfAborted();
  if (editor.repo.work !== accepted) throw new Error('包装选位期间作品已修改，请重试');
  const sources = audit.enabled
    ? loadOverlaySceneSources(editor.repo.directory, prepared, requests)
    : (Object.create(null) as Record<string, string>);
  return targets.map(({ clipId, payload, placement, options: placements, explicit }): Receipt => {
    const candidates = audit.enabled
      ? placements.map((value) =>
          measureCandidate({ prepared, audit, sources, clipId, placement: value, signal }),
        )
      : [];
    const chosen = chooseOverlayPlacement(work.aspectRatio, placement, candidates);
    if (!chosen) return defaultPlacement({ clipId, placement, explicit });
    payload.props.placement = chosen;
    const warnings = candidates.find((c) => c.placement === chosen)?.warnings;
    return {
      clipId,
      placement: chosen,
      mode: explicit ? 'explicit' : 'auto',
      warnings: warnings ? [...warnings.values()] : [],
    };
  });
}

/** 标记由宿主选位的修改卡，无分析或导演指定位置时保持原说明。 */
export function placementSummary(summary: string, placements: readonly Receipt[]) {
  return placements.some((p) => p.mode === 'auto') &&
    placements.every((p) => !p.warnings.length) &&
    !summary.endsWith(AUTO_PLACEMENT_NOTE)
    ? summary + AUTO_PLACEMENT_NOTE
    : summary;
}
