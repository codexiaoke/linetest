import type { ApplyStyleKitCommand, StyleKit, TemplateId } from '@linetest/contracts';
import type { HostRequest, OpenWork, WorkbenchHostContext } from '../types.js';
import { assertWorkStillOpen } from '../voice-align.js';
import { insertComponent } from './template-components.js';
import { warmTemplateThumbnails } from './template-thumbnails.js';
import {
  exportPersonalTemplates,
  savePersonalTemplate,
  userTemplateAppHandlers,
} from './template-user-handlers.js';

/** 启动扫描可能尚未返回，首次建项、创作者操作和导演工具共用相同的等待条件。 */
export async function ensureTemplatesLoaded(ctx: WorkbenchHostContext) {
  if (!ctx.templates.snapshot().styleKits.length) await ctx.refreshTemplates();
}

/** 显式选择的风格不能静默回退。 */
export function requireStyleKit(ctx: WorkbenchHostContext, id: TemplateId) {
  const kit = ctx.templates.resolveStyleKit(id);
  if (!kit) throw new Error('找不到指定风格包：' + id);
  return kit;
}

/** 作品只保存人声闪避配置，不把配乐建议当作已插入的音轨。 */
export function styleAudioMix(kit: StyleKit) {
  const { duckingEnabled, duckingGainDb } = kit.audioPackage;
  return { duckingEnabled, duckingGainDb };
}

function assertEditable(ctx: WorkbenchHostContext, current: OpenWork) {
  assertWorkStillOpen(ctx, current, current.media.signal);
  if (current.editor.view().status !== 'base') throw new Error('退出试看后才能应用模板');
}

async function saveFromWork(
  ctx: WorkbenchHostContext,
  current: OpenWork,
  req: Extract<HostRequest, { type: 'save_clip_as_component_template' | 'save_work_as_style_kit' }>,
) {
  await ensureTemplatesLoaded(ctx);
  assertEditable(ctx, current);
  return savePersonalTemplate(ctx, current, req);
}

/** 先发布目录，缩略图补齐后由后台任务再次广播，关闭时停止预热。 */
export const templateAppHandlers = {
  ...userTemplateAppHandlers,
  save_creative_guide(
    ctx: WorkbenchHostContext,
    req: Extract<HostRequest, { type: 'save_creative_guide' }>,
  ) {
    ctx.creativeGuides.save(req.guide, req.create, req.preview);
    ctx.broadcast();
  },
  delete_creative_guide(
    ctx: WorkbenchHostContext,
    req: Extract<HostRequest, { type: 'delete_creative_guide' }>,
  ) {
    ctx.creativeGuides.remove(req.id);
    ctx.broadcast();
  },
  async export_template_pack(
    ctx: WorkbenchHostContext,
    req: Extract<HostRequest, { type: 'export_template_pack' }>,
  ) {
    await ensureTemplatesLoaded(ctx);
    return exportPersonalTemplates(ctx, req);
  },
  async refresh_template_catalog(
    ctx: WorkbenchHostContext,
    req: Extract<HostRequest, { type: 'refresh_template_catalog' }>,
  ) {
    ctx.creativeGuides.refresh();
    // 展开个人模板时只重读指导文件，不触发画件缩略图的离屏渲染。
    if (req.guidesOnly) {
      ctx.broadcast();
      return;
    }
    await ctx.refreshTemplates();
    void warmTemplateThumbnails(ctx).catch(() => console.warn('模板缩略图刷新失败'));
  },
};

/** 创作者直接提交一批命令，由内核统一核验片段、音轨和转场定稿锁，不跳过锁定端点。 */
export const templateWorkHandlers = {
  // 仅用户可切换作品的创作偏好。沿用原子提交和撤销历史，不改主题、混音或任何片段。
  set_creative_guide(
    ctx: WorkbenchHostContext,
    current: OpenWork,
    req: Extract<HostRequest, { type: 'set_creative_guide' }>,
  ) {
    assertEditable(ctx, current);
    const { templateContext, ...work } = current.editor.repo.work;
    const styleKitId = templateContext?.styleKitId;
    const guide = req.id ? ctx.creativeGuides.resolve(req.id) : undefined;
    current.editor.edit({
      ...work,
      ...((styleKitId || guide) && {
        templateContext: { ...(styleKitId && { styleKitId }), ...(guide && { guide }) },
      }),
    });
  },
  save_clip_as_component_template: saveFromWork,
  save_work_as_style_kit: saveFromWork,
  async apply_style_kit(
    ctx: WorkbenchHostContext,
    current: OpenWork,
    req: Extract<HostRequest, { type: 'apply_style_kit' }>,
  ) {
    await ensureTemplatesLoaded(ctx);
    assertEditable(ctx, current);
    const kit = requireStyleKit(ctx, req.styleKitId);
    const command: ApplyStyleKitCommand = {
      type: 'apply_style_kit',
      styleKitId: kit.id,
      styleKitName: kit.name,
      visualTheme: kit.visualTheme,
      ...(req.applyAudioMix !== false && { audioMix: styleAudioMix(kit) }),
      ...(req.applyTransitions && {
        preferredTransition: kit.preferredTransition,
        ...(kit.transitionPalette && { transitionPalette: kit.transitionPalette }),
      }),
    };
    current.editor.command([command]);
  },
  async insert_component_template(
    ctx: WorkbenchHostContext,
    current: OpenWork,
    req: Extract<HostRequest, { type: 'insert_component_template' }>,
  ) {
    await ensureTemplatesLoaded(ctx);
    assertEditable(ctx, current);
    insertComponent(ctx.templates, current.editor, req);
  },
};
