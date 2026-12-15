import {
  ComponentTemplateMetaSchema,
  PublishedScenePathSchema,
  resolveTemplateProps,
  type DesktopRequest,
  type WorkDocument,
} from '@linetest/contracts';
import { workPath } from '../../../infra/acp-policy.js';
import { readTemplateFile } from '../registry/template-files.js';
import { personalId, publishTemplates } from './storage.js';
import { alignProps } from './props.js';
import { inspectScenes } from './inspect.js';

/** 片段仅由标识选择，源码和当前变量均由宿主从已打开的作品中取得。 */
export type SaveClipAsComponentTemplateInput = Omit<
  Extract<DesktopRequest, { type: 'save_clip_as_component_template' }>,
  'type'
> & {
  work: WorkDocument;
  configDir: string;
  workDirectory: string;
};

/** 只允许转正的独立文件。两种画幅通过相同的导入预审后才发布完整目录。 */
export async function saveClipAsComponentTemplate(input: SaveClipAsComponentTemplateInput) {
  const { work, configDir, workDirectory, clipId, name, tagline, description } = input;
  const id = personalId(input.id);
  const clip = work.tracks.flatMap((t) => t.clips).find((c) => c.id === clipId);
  if (!clip) throw new Error('找不到指定片段');
  const payload = clip.takes.find((t) => t.id === (input.takeId ?? clip.activeTakeId))?.payload;
  if (payload?.kind !== 'custom_scene') throw new Error('请选择自定义画面的候选版本');
  const path = workPath(workDirectory, PublishedScenePathSchema.parse(payload.path));
  const source = new TextDecoder('utf-8', { fatal: true }).decode(
    readTemplateFile(path, 256 * 1024),
  );
  const props = alignProps(
    resolveTemplateProps(payload.templateId, payload.props, work.variables),
    input.propsFields,
  );
  const runtime = payload.runtime ?? 'svg';
  const defaultDurationTicks = clip.range.endTick - clip.range.startTick;
  const [opaqueBackdrop] = await inspectScenes([
    { runtime, source, defaultDurationTicks, props: props.defaultProps, theme: work.visualTheme },
  ]);
  const meta = ComponentTemplateMetaSchema.parse({
    id,
    name,
    tagline,
    description,
    source: 'user',
    version: '1.0.0',
    license: 'Proprietary-User',
    category: input.category ?? (opaqueBackdrop ? 'stage' : 'overlay'),
    genres: input.genres ?? ['general'],
    tags: input.tags ?? [],
    runtime,
    opaqueBackdrop,
    trackPreference: opaqueBackdrop ? 'main' : 'overlay',
    supportedAspectRatios: ['16:9', '9:16'],
    defaultDurationTicks,
    ...props,
  });
  publishTemplates(configDir, [{ kind: 'component', meta, source }]);
  return { id, meta };
}
