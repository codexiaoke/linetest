import {
  deleteUserTemplate,
  exportTemplatePack,
  importTemplatePack,
  saveClipAsComponentTemplate,
  saveWorkAsBlueprint,
} from '../../domains/templates/index.js';
import type { HostRequest, OpenWork, WorkbenchHostContext } from '../types.js';
import { warmTemplateThumbnails } from './template-thumbnails.js';

type Request<T extends HostRequest['type']> = Extract<HostRequest, { type: T }>;

// 领域方法只接收业务字段，工作台的路由标识不属于模板数据。
function templateInput<T extends HostRequest>({ type, ...input }: T) {
  void type;
  return input;
}

/** 只广播经领域校验的名称与数量，对话框返回的本机路径不进入快照。 */
function notify(ctx: WorkbenchHostContext, notice: string) {
  ctx.templateNotice = notice;
  ctx.broadcast();
}

/** 新条目先对检索和插入可见，首帧渲染失败不影响已完成的写入。 */
async function publishCatalog(ctx: WorkbenchHostContext, notice: string) {
  await ctx.refreshTemplates('after-write');
  void warmTemplateThumbnails(ctx).catch(() => console.warn('模板缩略图刷新失败'));
  notify(ctx, notice);
}

/** 从已核验的正式作品取源码和结构，IPC 只提供片段标识及模板信息。 */
export async function savePersonalTemplate(
  ctx: WorkbenchHostContext,
  current: OpenWork,
  req: Request<'save_clip_as_component_template' | 'save_work_as_blueprint'>,
) {
  const { work, directory } = current.editor.repo;
  const configDir = ctx.userTemplatesRoot;
  if (req.type === 'save_clip_as_component_template') {
    const saved = await saveClipAsComponentTemplate({
      ...templateInput(req),
      work,
      configDir,
      workDirectory: directory,
    });
    return publishCatalog(ctx, '已存为个人画件「' + saved.meta.name + '」');
  }
  const saved = saveWorkAsBlueprint({
    ...templateInput(req),
    work,
    configDir,
    registry: ctx.templates,
  });
  const style = saved.createdStyleKit ? '（含同步保存的个人风格）' : '';
  await publishCatalog(ctx, '已存为个人成片配方「' + saved.blueprint.name + '」' + style);
}

/** 导出只读当前个人目录，不把取消保存当成成功。 */
export async function exportPersonalTemplates(
  ctx: WorkbenchHostContext,
  req: Request<'export_template_pack'>,
) {
  const choose = ctx.options.chooseTemplatePackExportPath;
  if (!choose) throw new Error('当前环境不支持选择模板包保存位置');
  const outputPath = await choose(req.name);
  if (!outputPath || ctx.closed) return;
  const summary = await exportTemplatePack({
    ...templateInput(req),
    configDir: ctx.userTemplatesRoot,
    registry: ctx.templates,
    userProvider: ctx.userTemplateProvider,
    outputPath,
  });
  notify(ctx, '已导出模板包「' + summary.packName + '」');
}

/** 导入和移除只依赖个人模板目录，首页未打开作品时也可操作。 */
export const userTemplateAppHandlers = {
  async delete_user_template(ctx: WorkbenchHostContext, req: Request<'delete_user_template'>) {
    deleteUserTemplate({ configDir: ctx.userTemplatesRoot, kind: req.kind, id: req.id });
    await ctx.refreshTemplates('after-write');
    notify(ctx, '已移除个人模板');
  },
  async import_template_pack(ctx: WorkbenchHostContext) {
    const choose = ctx.options.chooseTemplatePackImportPath;
    if (!choose) throw new Error('当前环境不支持选择模板包文件');
    const packFilePath = await choose();
    if (!packFilePath || ctx.closed) return;
    const summary = await importTemplatePack({ configDir: ctx.userTemplatesRoot, packFilePath });
    const { packName, components, styleKits, blueprints } = summary;
    await publishCatalog(
      ctx,
      `已导入模板包「${packName}」：${components.length} 个画件、${styleKits.length} 套风格、${blueprints.length} 个配方`,
    );
  },
};
