import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  BUILTIN_STYLE_KITS,
  SafeRelativeDirSchema,
  SCENE_TEMPLATE_IDS,
  TemplateIdSchema,
  TemplateKindSchema,
  type ComponentTemplateMeta,
  type DirectorBlueprint,
  type StyleKit,
  type TemplateId,
  type TemplateKind,
} from '@linetest/contracts';
import { canonicalPath } from '../../../infra/acp-policy.js';
import { writeFileAtomic } from '../../../infra/atomic-fs.js';
import { BUILTIN_DIRECTOR_BLUEPRINTS, BUILTIN_HTML_COMPONENTS } from '../html-builtin/index.js';
import { assertPortableMetadata } from '../registry/metadata.js';
import { templateRoot } from '../registry/template-files.js';

const reserved = new Set<string>([
  ...SCENE_TEMPLATE_IDS,
  ...[...BUILTIN_HTML_COMPONENTS, ...BUILTIN_STYLE_KITS, ...BUILTIN_DIRECTOR_BLUEPRINTS].map(
    (item) => item.id,
  ),
]);

/** 目录在三类模板之间共用标识空间，不能用另一种类型遮住内置项。 */
export function personalId(id: string = 'user_' + randomUUID()): TemplateId {
  TemplateIdSchema.parse(id);
  SafeRelativeDirSchema.parse(id);
  if (reserved.has(id)) throw new Error('不能使用内置模板标识：' + id);
  return id;
}

export type PersonalTemplate =
  | { kind: 'component'; meta: ComponentTemplateMeta; source: string }
  | { kind: 'style_kit'; meta: StyleKit }
  | { kind: 'blueprint'; meta: DirectorBlueprint };

const sections = { component: 'components', style_kit: 'styles', blueprint: 'blueprints' };

function targetPath(root: string, kind: TemplateKind, id: TemplateId) {
  return join(root, sections[kind], kind === 'component' ? id : id + '.json');
}

/** 目录和包共用一种表示。只允许宿主指定同级入口，不能让清单控制实际写盘路径。 */
export function templateFiles(item: PersonalTemplate) {
  const { meta, kind } = item;
  const target = targetPath('', kind, personalId(meta.id));
  assertPortableMetadata(meta);
  const data = item.kind === 'component' ? { ...meta, sourceFile: 'scene.ts' } : meta;
  const json = Buffer.from(JSON.stringify(data));
  if (json.length > 512 * 1024) throw new Error('模板清单过大');
  return item.kind === 'component'
    ? new Map([
        [join(target, 'manifest.json'), json],
        [join(target, 'scene.ts'), Buffer.from(item.source)],
      ])
    : new Map([[target, json]]);
}

function checkDirectory(path: string) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if ((stat && !stat.isDirectory()) || canonicalPath(path) !== path)
    throw new Error('个人模板目录不安全');
}

function checkedRoot(configDir: string) {
  const root = join(templateRoot(configDir), 'templates');
  checkDirectory(root);
  return root;
}

// 删除或替换之前检查整棵旧目录，拒绝软链、特殊文件及共享 inode。
function checkExisting(path: string, directory: boolean): boolean {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return false;
  if (canonicalPath(path) !== path || stat.isDirectory() !== directory)
    throw new Error('个人模板路径不安全');
  if (directory) {
    for (const child of readdirSync(path, { withFileTypes: true }))
      checkExisting(join(path, child.name), child.isDirectory());
  } else if (!stat.isFile() || stat.nlink !== 1) throw new Error('个人模板文件不安全');
  return true;
}

function destination(root: string, item: PersonalTemplate, replace: boolean) {
  const {
    kind,
    meta: { id },
  } = item;
  const path = targetPath(root, kind, personalId(id));
  for (const section of TemplateKindSchema.options) {
    const other = targetPath(root, section, id);
    checkDirectory(dirname(other));
    if (section !== kind && lstatSync(other, { throwIfNoEntry: false }))
      throw new Error('其他类型模板已使用该标识：' + id);
  }
  const exists = checkExisting(path, kind === 'component');
  if (exists && !replace) throw new Error('个人模板已存在：' + id);
  return { path, exists };
}

interface Change {
  path: string;
  backup?: string;
  published: boolean;
}

function rollback(changes: Change[]) {
  const failures: unknown[] = [];
  for (const { path, backup, published } of changes.reverse()) {
    try {
      if (published) rmSync(path, { recursive: true, force: true });
      if (backup) renameSync(backup, path);
    } catch (err) {
      failures.push(err);
    }
  }
  return failures;
}

/** 统一包装文件系统错误，避免把本机绝对路径或临时目录名带出到工作台提示。 */
function safeFsError(error: unknown, fallback: string): Error {
  if (error instanceof Error && !('code' in error)) return error;
  return new Error(fallback);
}

/** 全部目标预检并备齐新文件后才发布。旧项在整批成功前不删除，回滚异常时保留备份且不吞掉原错误。 */
export function publishTemplates(configDir: string, items: PersonalTemplate[], replace = false) {
  const root = checkedRoot(configDir);
  const ids = new Set(items.map((item) => item.meta.id));
  if (!items.length || ids.size !== items.length) throw new Error('个人模板为空或标识重复');
  const targets = items.map((item) => ({
    ...destination(root, item, replace),
    item,
    files: templateFiles(item),
  }));
  const staging = join(root, '.stage-' + randomUUID());
  const changes: Change[] = [];
  const cleanup = () => {
    try {
      rmSync(staging, { recursive: true, force: true });
    } catch {
      // 临时目录清理失败不掩盖已完成的发布或原始异常。
    }
  };
  try {
    mkdirSync(root, { recursive: true, mode: 0o700 });
    checkDirectory(root);
    mkdirSync(staging, { mode: 0o700 });
    for (const { files } of targets) {
      for (const [relative, data] of files) {
        const file = join(staging, relative);
        mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
        writeFileAtomic(file, data);
      }
    }
    for (const { path, item, exists } of targets) {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      if (destination(root, item, replace).exists !== exists) throw new Error('个人模板已变化');
      const change: Change = { path, published: false };
      if (exists) {
        const backup = join(staging, '.previous-' + item.meta.id);
        renameSync(path, backup);
        change.backup = backup;
      }
      changes.push(change);
      renameSync(targetPath(staging, item.kind, item.meta.id), path);
      change.published = true;
    }
  } catch (error) {
    const rollbackErrors = rollback(changes);
    if (!rollbackErrors.length) cleanup();
    throw safeFsError(error, '写入个人模板失败，请检查模板目录读写权限');
  }
  cleanup();
}

/** 仅删除经过身份核验的个人项。同目录改名后扫描器立即看不到整项，清理失败不回迁残缺目录。 */
export function deleteUserTemplate(input: {
  configDir: string;
  kind: TemplateKind;
  id: TemplateId;
}) {
  const id = personalId(TemplateIdSchema.parse(input.id));
  const kind = TemplateKindSchema.parse(input.kind);
  const path = targetPath(checkedRoot(input.configDir), kind, id);
  checkDirectory(dirname(path));
  if (!checkExisting(path, kind === 'component')) throw new Error('个人模板不存在：' + id);
  const trash = join(dirname(path), '.trash-' + randomUUID());
  try {
    renameSync(path, trash);
  } catch (error) {
    throw safeFsError(error, '移除个人模板失败，请检查模板目录权限');
  }
  try {
    rmSync(trash, { recursive: true, force: true });
  } catch {
    // 已改名到隐藏 .trash-* 后禁止迁回原路径，避免把删到一半的残缺模板重新放回目录。
    console.warn('已移出个人模板，但清理临时回收目录失败');
  }
}
