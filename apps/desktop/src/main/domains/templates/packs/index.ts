import { randomUUID } from 'node:crypto';
import { lstatSync, realpathSync } from 'node:fs';
import { basename, dirname, extname, isAbsolute, join, sep } from 'node:path';
import {
  DesktopRequestSchema,
  TemplatePackManifestSchema,
  type DesktopRequest,
  type TemplateId,
} from '@linetest/contracts';
import { canonicalPath } from '../../../infra/acp-policy.js';
import { writeFileAtomic } from '../../../infra/atomic-fs.js';
import {
  personalId,
  publishTemplates,
  templateFiles,
  type PersonalTemplate,
} from '../capture/storage.js';
import type { TemplateRegistry } from '../registry/template-registry.js';
import type { UserTemplateCatalogProvider } from '../registry/user-provider.js';
import { readTemplateFile, templateRoot } from '../registry/template-files.js';
import { PACK_LIMIT, readLtpackZip, writeLtpackZip } from './ltpack-zip.js';
import { validatePack } from './manifest.js';

/** 两个绝对路径仅由主进程提供，绝不出现在 IPC 请求里。 */
export type ExportTemplatePackInput = Omit<
  Extract<DesktopRequest, { type: 'export_template_pack' }>,
  'type'
> & {
  configDir: string;
  registry: TemplateRegistry;
  userProvider: UserTemplateCatalogProvider;
  outputPath: string;
};

function packPath(path: string) {
  if (
    !isAbsolute(path) ||
    extname(path).toLowerCase() !== '.ltpack' ||
    path.split(/[\\/]/).includes('..')
  )
    throw new Error('请选择 .ltpack 文件');
  // 允许用户从含系统/云盘目录软链的路径中选择模板包，但目标文件自身必须是非软链的单链接普通文件。
  let parent: string;
  try {
    parent = realpathSync.native(dirname(path));
  } catch {
    throw new Error('模板包目录无效');
  }
  if (!lstatSync(parent).isDirectory()) throw new Error('模板包目录无效');
  const target = join(parent, basename(path));
  const stat = lstatSync(target, { throwIfNoEntry: false });
  if (canonicalPath(target) !== target || (stat && (!stat.isFile() || stat.nlink !== 1)))
    throw new Error('模板包文件不安全');
  return target;
}

function missing(id: TemplateId): never {
  throw new Error('只能导出已登记且存在的个人模板：' + id);
}

async function selectedTemplates(input: ExportTemplatePackInput) {
  const { registry, userProvider } = input;
  const live = await userProvider.listTemplates();
  const items: PersonalTemplate[] = [];
  for (const id of input.componentIds) {
    if (registry.resolveComponent(personalId(id))?.source !== 'user') missing(id);
    const current = userProvider.resolveUserComponentSource(id);
    if (!current) missing(id);
    items.push({ kind: 'component', meta: current.meta, source: current.source });
  }
  for (const id of input.styleKitIds) {
    personalId(id);
    const meta = live.styleKits.find((item) => item.id === id);
    if (!meta || registry.resolveStyleKit(id)?.source !== 'user') missing(id);
    items.push({ kind: 'style_kit', meta });
  }
  for (const id of input.blueprintIds) {
    personalId(id);
    const meta = live.blueprints.find((item) => item.id === id);
    if (!meta || registry.resolveBlueprint(id)?.source !== 'user') missing(id);
    items.push({ kind: 'blueprint', meta });
  }
  return items;
}

/** 重新读取用户目录，消除缓存与磁盘之间的身份差异。导出与导入共用完整预审。 */
export async function exportTemplatePack(input: ExportTemplatePackInput) {
  const { configDir, registry, userProvider, outputPath, ...options } = input;
  const req = DesktopRequestSchema.parse({ ...options, type: 'export_template_pack' });
  if (req.type !== 'export_template_pack') throw new Error('模板包请求无效');
  const path = packPath(outputPath);
  if (path.startsWith(join(templateRoot(configDir), 'templates') + sep))
    throw new Error('请将模板包保存到个人模板目录之外');
  const items = await selectedTemplates({ ...req, configDir, registry, userProvider, outputPath });
  const pack = TemplatePackManifestSchema.parse({
    schemaVersion: 1,
    id: 'pack_' + randomUUID(),
    license: 'Proprietary-User',
    name: req.name,
    version: req.version ?? '1.0.0',
    author: req.author,
    description: req.description,
    components: req.componentIds.map((id) => 'components/' + id + '/manifest.json'),
    styleKits: req.styleKitIds.map((id) => 'styles/' + id + '.json'),
    blueprints: req.blueprintIds.map((id) => 'blueprints/' + id + '.json'),
  });
  const files = new Map([['pack.json', Buffer.from(JSON.stringify(pack))]]);
  for (const item of items) {
    for (const [relative, data] of templateFiles(item))
      files.set(relative.split(sep).join('/'), data);
  }
  const { summary } = await validatePack(new Map(files));
  const bytes = writeLtpackZip(files);
  const verifyTarget = () => {
    if (packPath(outputPath) !== path) throw new Error('模板包保存位置已变化');
  };
  verifyTarget();
  writeFileAtomic(path, bytes, { beforeRename: verifyTarget });
  return summary;
}

/** 所有文件在内存中完成核验之后才创建模板目录；默认禁止静默覆盖同名已有个人模板。 */
export async function importTemplatePack(input: {
  configDir: string;
  packFilePath: string;
  replace?: boolean;
}) {
  const bytes = readTemplateFile(packPath(input.packFilePath), PACK_LIMIT);
  const { items, summary } = await validatePack(readLtpackZip(bytes));
  publishTemplates(input.configDir, items, input.replace === true);
  return summary;
}
