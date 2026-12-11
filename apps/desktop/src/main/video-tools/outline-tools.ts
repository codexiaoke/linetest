import { DIRECTOR_PACK_CATALOG, VideoToolSchemas, type ClipPayload } from '@linetest/contracts';
import { captureEventsForPath } from '../capture-events.js';
import { getEditingGuide } from '../editing-guide.js';
import { readSceneSource } from './scene-source-reader.js';
import type { ToolContext } from './tool-context.js';

/** 生成片段当前采用候选的极简内容摘要（不超过 48 字），供大纲一次看全片。 */
function clipOutlinePreview(payload: ClipPayload | undefined): string | undefined {
  if (!payload) return undefined;
  switch (payload.kind) {
    case 'narration': {
      const compact = payload.text.replace(/\s+/g, ' ').trim();
      return compact.length > 48 ? compact.slice(0, 47) + '…' : compact || undefined;
    }
    case 'custom_scene':
      return `${payload.runtime ?? 'svg'}: ${payload.path}`;
    case 'primitive_scene': {
      const kinds = [...new Set(payload.objects.map((o) => o.kind))];
      return kinds.length ? kinds.slice(0, 3).join(', ') : 'empty_primitive_scene';
    }
    case 'media':
      return `${payload.stream}: ${payload.assetId}`;
  }
}

/** 按主题渐进返回导演制作规范。 */
export function getEditingGuideTool(ctx: ToolContext, input: unknown) {
  const { services } = ctx;
  const { topic } = VideoToolSchemas.get_editing_guide.input.parse(input);
  return VideoToolSchemas.get_editing_guide.output.parse(
    (services.getGuide ?? getEditingGuide)(topic),
  );
}

/** 列出内置导演风格套件目录。 */
export function listDirectorPacksTool(_ctx: ToolContext, input: unknown) {
  VideoToolSchemas.list_director_packs.input.parse(input);
  return VideoToolSchemas.list_director_packs.output.parse({
    packs: [...DIRECTOR_PACK_CATALOG],
  });
}

/** 返回全片轨道、片段摘要与待审卡数量，供智能体一次看全片。 */
export function getWorkOutlineTool(ctx: ToolContext) {
  const { editor, work } = ctx;
  const { clips } = editor.domain.resolve(work);
  const resolved = new Map(clips.map((c) => [c.clipId, c.range]));
  const pendingCardCount = editor.log.state.messages
    .flatMap(({ items }) => items)
    .filter((item) => item.kind === 'modification' && item.card.status === 'pending').length;
  return VideoToolSchemas.get_work_outline.output.parse({
    workId: work.metadata.id,
    title: work.metadata.title,
    aspectRatio: work.aspectRatio,
    fps: work.fps,
    totalDurationTicks: clips.reduce((end, clip) => Math.max(end, clip.range.endTick), 0),
    visualTheme: work.visualTheme,
    ...(work.audioMix && { audioMix: work.audioMix }),
    pronunciationDict: work.pronunciationDict,
    pendingCardCount,
    tracks: work.tracks.map((t) => ({
      id: t.id,
      kind: t.kind,
      title: t.title,
      clips: t.clips.map((c) => {
        const active = c.takes.find((item) => item.id === c.activeTakeId);
        const preview = clipOutlinePreview(active?.payload);
        return {
          id: c.id,
          title: c.title,
          range: resolved.get(c.id) ?? c.range,
          locked: c.locks.locked,
          ...(active ? { kind: active.payload.kind, activeTakeLabel: active.label } : {}),
          takeCount: c.takes.length,
          ...(preview ? { preview } : {}),
        };
      }),
    })),
  });
}

/** 返回已登记素材与跨档脱敏后的配音、插件公开状态。 */
export function listAssetsTool(ctx: ToolContext, input: unknown) {
  const { services, work } = ctx;
  VideoToolSchemas.list_assets.input.parse(input);
  const speechEngine = services.speechEngine?.() ?? {
    provider: 'system',
    label: process.platform === 'darwin' ? 'macOS 系统语音' : '未配置外部配音服务',
    configured: process.platform === 'darwin',
  };
  const speech = services.speechProfiles?.();
  const plugins = services.mediaPlugins?.();
  return VideoToolSchemas.list_assets.output.parse({
    assets: work.assets.map((asset) => {
      const state = services.analysis?.status(asset.id);
      return state
        ? {
            ...asset,
            analysis: {
              status: state.status,
              shotCount: state.shotCount,
              transcriptStatus: state.transcriptStatus,
            },
          }
        : asset;
    }),
    speechEngine,
    speechProfiles: speech?.profiles ?? [],
    activeSpeechProfileId: speech?.activeProfileId ?? null,
    mediaSources: plugins?.mediaSources ?? [],
    generativePlugins: plugins?.generativePlugins ?? [],
  });
}

/** 出处反查：按代码或数据来源查询引用它的片段。 */
export function queryProvenanceTool(ctx: ToolContext, input: unknown) {
  return ctx.editor.repo.index.queryProvenance(
    VideoToolSchemas.query_provenance.input.parse(input),
  );
}

/** 返回单个片段详情与录屏点击事件，默认省略非采用候选与词表。 */
export async function inspectClipTool(ctx: ToolContext, input: unknown) {
  const { editor, request, work } = ctx;
  const { clipId, includeAllTakes, includeWords } =
    VideoToolSchemas.inspect_clip.input.parse(input);
  const rawClip = work.tracks.flatMap((t) => t.clips).find((c) => c.id === clipId);
  if (!rawClip) throw new Error('片段不存在');
  const activeTakeObj = rawClip.takes.find((t) => t.id === rawClip.activeTakeId);
  const active = activeTakeObj?.payload;
  const asset =
    active?.kind === 'media' ? work.assets.find((a) => a.id === active.assetId) : undefined;
  const clicks =
    asset?.location.kind === 'archived'
      ? (
          await captureEventsForPath(editor.repo.directory, asset.location.path, {
            signal: request,
          })
        ).clicks
      : [];
  const wordCount = active?.kind === 'narration' ? active.words.length : undefined;
  const stripWords = (t: (typeof rawClip.takes)[number]) =>
    !includeWords && t.payload.kind === 'narration' && t.payload.words.length > 0
      ? { ...t, payload: { ...t.payload, words: [] } }
      : t;
  const takes =
    includeAllTakes || !activeTakeObj ? rawClip.takes.map(stripWords) : [stripWords(activeTakeObj)];
  const otherTakes = includeAllTakes
    ? undefined
    : rawClip.takes
        .filter((t) => t.id !== rawClip.activeTakeId)
        .map((t) => ({ id: t.id, label: t.label, kind: t.payload.kind }));
  return VideoToolSchemas.inspect_clip.output.parse({
    clip: { ...rawClip, takes },
    clicks,
    ...(otherTakes && otherTakes.length > 0 ? { otherTakes } : {}),
    ...(wordCount !== undefined ? { wordCount } : {}),
  });
}

/** 无跟随读取作品 `scenes/` 内的自定义画面源码。 */
export function readCustomSceneSourceTool(ctx: ToolContext, input: unknown) {
  const { editor } = ctx;
  const { path } = VideoToolSchemas.read_custom_scene_source.input.parse(input);
  return VideoToolSchemas.read_custom_scene_source.output.parse({
    path,
    source: readSceneSource(editor.repo.directory, path),
  });
}
