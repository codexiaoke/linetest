import { randomUUID } from 'node:crypto';
import { unlinkSync } from 'node:fs';
import { ClipSchema, type Clip, type WorkCommand } from '@linetest/contracts';
import type { ContainerLayout } from '@linetest/scene-runtime';
import type {
  MaterializedComponentResult,
  TemplateRegistry,
} from '../../domains/templates/index.js';
import type { WorkEditor } from '../../domains/work/index.js';
import { workPath } from '../../infra/acp-policy.js';
import { createFileAtomic } from '../../infra/atomic-fs.js';
import { transpileCustomSceneSource } from '../../infra/media/custom-scene-compiler.js';
import type { HostRequest } from '../types.js';

type InsertRequest = Extract<HostRequest, { type: 'insert_component_template' }>;

/** 缩略图与正式片段使用相同的运行时、默认参数和时长，变量引用留给作品准备阶段解析。 */
export function componentClip(
  meta: { id: string; name: string },
  component: MaterializedComponentResult,
  startTick: number,
  mediaClipIds?: readonly string[],
) {
  const id = randomUUID();
  const path = 'scenes/' + meta.id + '-' + id + '.ts';
  const payload = {
    kind: 'custom_scene',
    path,
    templateId: meta.id,
    ...(mediaClipIds?.length ? { containerMediaClipIds: [...mediaClipIds] } : {}),
    runtime: component.runtime,
    props: component.props,
  };
  const clip = ClipSchema.parse({
    id,
    title: meta.name,
    range: { startTick, endTick: startTick + component.durationTicks },
    activeTakeId: 'original',
    takes: [{ id: 'original', label: meta.name, payload }],
  });
  return { clip, path };
}

function buildContainerTransforms(
  clips: readonly Clip[],
  mediaClipIds: readonly string[],
  layout: ContainerLayout,
): WorkCommand[] {
  const commands: WorkCommand[] = [];
  for (const [index, clipId] of mediaClipIds.entries()) {
    const clip = clips.find((c) => c.id === clipId);
    if (!clip) throw new Error('找不到容器绑定的素材片段：' + clipId);
    for (const aspectRatio of ['16:9', '9:16'] as const) {
      const rect = layout[aspectRatio][index];
      if (!rect) throw new Error('素材数量超出容器槽位');
      const crop =
        aspectRatio === '9:16'
          ? (clip.aspectOverrides['9:16']?.crop ?? clip.transform?.crop)
          : clip.transform?.crop;
      commands.push({
        type: 'set_transform',
        clipId: clip.id,
        aspectRatio,
        transform: {
          ...rect,
          fit: 'cover',
          rotationDegrees: 0,
          opacity: 1,
          blendMode: 'normal',
          ...(crop && { crop }),
        },
      });
    }
  }
  return commands;
}

/** 只对自动选轨补建缺失的轨道，显式指定的轨道消失时不能改投其他轨道。 */
function componentTarget(
  editor: WorkEditor,
  req: InsertRequest,
  component: MaterializedComponentResult,
  commands: WorkCommand[],
) {
  const { work } = editor.repo;
  const kind = component.opaqueBackdrop ? 'main' : 'overlay';
  let startTick = req.startTick ?? 0;
  if (req.newTrack) {
    const id = randomUUID();
    const index = work.tracks.filter((t) => t.kind === 'overlay').length + 1;
    commands.push({ type: 'add_track', track: { id, kind: 'overlay', title: '叠加层 ' + index } });
    return { trackId: id, startTick };
  }
  const track = req.trackId
    ? work.tracks.find((t) => t.id === req.trackId)
    : work.tracks.findLast((t) => t.kind === kind);
  if (!track) {
    if (req.trackId) throw new Error('找不到目标轨道');
    const id = randomUUID();
    const title = kind === 'main' ? '主画面' : '叠加层';
    commands.push({ type: 'add_track', track: { id, kind, title } });
    return { trackId: id, startTick };
  }
  if (track.kind !== 'main' && track.kind !== 'overlay') throw new Error('请选择画面轨道');
  // 与拖入旧模板一致，按解析后的锚点区间顺延到首个足够长的空位。
  const occupied = editor.domain
    .resolve(work)
    .clips.filter((c) => c.trackId === track.id)
    .sort((a, b) => a.range.startTick - b.range.startTick);
  for (const { range } of occupied) {
    if (startTick + component.durationTicks <= range.startTick) break;
    startTick = Math.max(startTick, range.endTick);
  }
  return { trackId: track.id, startTick };
}

/** 内核整批校验和查锁后才独占创建源码。清单未提交时只回收本次创建的文件。 */
export function insertComponent(
  templates: TemplateRegistry,
  editor: WorkEditor,
  req: InsertRequest,
) {
  const { repo } = editor;
  const before = repo.work;
  const meta = templates.resolveComponent(req.templateId);
  if (!meta) throw new Error('找不到指定画件：' + req.templateId);
  const component = templates.materializeComponent({
    templateId: meta.id,
    ...(req.props && { props: req.props }),
    ...(before.variables && { variables: before.variables }),
  });
  const commands: WorkCommand[] = [];
  const { trackId, startTick } = componentTarget(editor, req, component, commands);
  const mediaClipIds = component.layout && req.mediaClipIds?.length ? req.mediaClipIds : undefined;
  const { clip, path } = componentClip(meta, component, startTick, mediaClipIds);
  const file = workPath(repo.directory, path);
  transpileCustomSceneSource(component.source, path, component.runtime);
  commands.push({ type: 'add_clip', trackId, clip });
  if (mediaClipIds && component.layout) {
    const allClips = before.tracks.flatMap((t) => t.clips);
    commands.push(...buildContainerTransforms(allClips, mediaClipIds, component.layout));
  }
  let created = false;
  try {
    editor.command(commands, () => {
      createFileAtomic(file, component.source);
      created = true;
    });
  } catch (error) {
    if (created && repo.work === before && !repo.requiresReopen) unlinkSync(file);
    throw error;
  }
}
