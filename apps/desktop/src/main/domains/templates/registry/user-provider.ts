import { lstatSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  ComponentTemplateMetaSchema,
  DirectorBlueprintSchema,
  SafeRelativeDirSchema,
  StyleKitSchema,
  TemplateIdSchema,
  type ComponentTemplateMeta,
  type CustomSceneRuntime,
  type TemplateCatalogProvider,
  type TemplateId,
} from '@linetest/contracts';
import type { z } from 'zod';
import { canonicalPath } from '../../../infra/acp-policy.js';
import { AppConfigStore } from '../../../infra/config/config-store.js';
import { sha256 } from '../../../infra/media/scene-files.js';
import { assertPortableMetadata } from './metadata.js';
import { readTemplateFile, templateRoot } from './template-files.js';

type Section = 'components' | 'styles' | 'blueprints';
const manifest = ComponentTemplateMetaSchema.extend({
  // 源文件只能与清单同级，禁止用入口名读配置或跳转到另一个模板。
  sourceFile: SafeRelativeDirSchema.regex(/\.(?:tsx?|m?js)$/).default('scene.ts'),
});
const decoder = new TextDecoder('utf-8', { fatal: true });

function readMetadata<T extends { id: string }>(
  path: string,
  id: TemplateId,
  schema: z.ZodType<T>,
): T {
  const raw: unknown = JSON.parse(decoder.decode(readTemplateFile(path, 512 * 1024)));
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('模板清单无效');
  const meta = schema.parse({ ...raw, source: 'user' });
  if (meta.id !== id) throw new Error('模板标识与文件名不一致');
  assertPortableMetadata(meta);
  return meta;
}

/** 用户模板仅以普通文件读取。清单不能声明自身来源，源码从不进入跨进程快照。 */
export class UserTemplateCatalogProvider implements TemplateCatalogProvider {
  readonly id = 'user';
  readonly source = 'user';
  private readonly sourceHashes = new Map<TemplateId, string>();

  constructor(
    private readonly configDir = new AppConfigStore().configDir,
    private readonly warn: (message: string) => void = console.warn,
  ) {}

  private directory(section: Section) {
    const dir = join(templateRoot(this.configDir), 'templates', section);
    if (canonicalPath(dir) !== dir) throw new Error('用户模板目录不允许链接');
    const stat = lstatSync(dir, { throwIfNoEntry: false });
    if (stat && !stat.isDirectory()) throw new Error('用户模板目录无效');
    return stat ? dir : undefined;
  }

  private scan<T>(section: Section, load: (path: string, id: TemplateId) => T): T[] {
    const entries: T[] = [];
    try {
      const dir = this.directory(section);
      if (!dir) return entries;
      for (const name of readdirSync(dir).sort()) {
        if (section !== 'components' && !name.endsWith('.json')) continue;
        const id = TemplateIdSchema.safeParse(section === 'components' ? name : name.slice(0, -5));
        if (!id.success) continue;
        try {
          entries.push(load(join(dir, name), id.data));
        } catch {
          // 单项损坏只告警，文件系统错误和解析错误可能含路径或原始清单，不能直接记录。
          this.warn('已跳过无效的个人模板：' + section + '/' + id.data);
        }
      }
    } catch {
      this.warn('无法读取个人模板目录：' + section);
    }
    return entries;
  }

  private readComponent(directory: string, id: TemplateId) {
    if (!lstatSync(directory).isDirectory() || canonicalPath(directory) !== directory)
      throw new Error('画件目录不安全');
    const { sourceFile, ...meta } = readMetadata(join(directory, 'manifest.json'), id, manifest);
    // 用户不能用清单绕过宿主的缩略图检查，也不能给本地脚本授予旧版内置身份。
    delete meta.thumbnailDataUrl;
    delete meta.legacySceneTemplateId;
    const source = decoder.decode(readTemplateFile(join(directory, sourceFile), 256 * 1024));
    if (!source.trim()) throw new Error('画件源码为空');
    return { runtime: meta.runtime, source, meta };
  }

  /** 缺失目录返回空集合；扫描也核验源码，避免坏画件遮住同名的可用模板。 */
  async listTemplates() {
    this.sourceHashes.clear();
    return {
      components: this.scan('components', (dir, id) => {
        const { meta, source } = this.readComponent(dir, id);
        this.sourceHashes.set(id, sha256(source));
        return meta;
      }),
      styleKits: this.scan('styles', (path, id) => readMetadata(path, id, StyleKitSchema)),
      blueprints: this.scan('blueprints', (path, id) => {
        const meta = readMetadata(path, id, DirectorBlueprintSchema);
        delete meta.thumbnailDataUrl;
        return meta;
      }),
    };
  }

  /** 首帧按本次扫描的源码摘要寻址，挂接缩略图不再同步读一遍全部用户文件。 */
  componentSourceHash(id: TemplateId) {
    return this.sourceHashes.get(id);
  }

  /** 物化前重新校验目录、清单和源码，拒绝扫描后换入的软链；此处不执行用户脚本。 */
  resolveUserComponentSource(id: TemplateId):
    | {
        runtime: CustomSceneRuntime;
        source: string;
        meta: ComponentTemplateMeta;
      }
    | undefined {
    if (!TemplateIdSchema.safeParse(id).success) return;
    try {
      const dir = this.directory('components');
      if (!dir) return;
      const path = join(dir, id);
      if (lstatSync(path, { throwIfNoEntry: false })) return this.readComponent(path, id);
    } catch {
      this.warn('无法读取个人画件：' + id);
    }
  }
}
