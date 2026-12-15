import type { ApplyStyleKitCommand, StyleKit, TemplateId } from '@linetest/contracts';
import type { HostRequest, OpenWork, WorkbenchHostContext } from '../types.js';
import { assertWorkStillOpen } from '../voice-align.js';
import { insertComponent } from './template-components.js';
import { warmTemplateThumbnails } from './template-thumbnails.js';

/** 启动扫描可能尚未返回，首次建项、创作者操作和导演工具共用相同的等待条件。 */
export async function ensureTemplatesLoaded(ctx: WorkbenchHostContext) {
  if (!ctx.templates.snapshot().styleKits.length) await ctx.refreshTemplates();
}

/** 显式选择和配方默认风格都不能静默回退。 */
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

// 在文件对话框和目录刷新接线前，不能把请求已分派误报为已保存。
function personalTemplatesUnavailable(): never {
  throw new Error('个人模板沉淀与模板包功能尚未接入工作台');
}

/** 先发布目录，缩略图补齐后由后台任务再次广播，关闭时停止预热。 */
export const templateAppHandlers = {
  delete_user_template: personalTemplatesUnavailable,
  export_template_pack: personalTemplatesUnavailable,
  import_template_pack: personalTemplatesUnavailable,
  async refresh_template_catalog(ctx: WorkbenchHostContext) {
    await ctx.refreshTemplates();
    void warmTemplateThumbnails(ctx).catch(() => console.warn('模板缩略图刷新失败'));
  },
};

/** 创作者直接提交一批命令，由内核统一核验片段、音轨和转场定稿锁，不跳过锁定端点。 */
export const templateWorkHandlers = {
  save_clip_as_component_template: personalTemplatesUnavailable,
  save_work_as_blueprint: personalTemplatesUnavailable,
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
      ...(req.applyTransitions && { preferredTransition: kit.preferredTransition }),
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
