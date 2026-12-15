import { lstatSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { AspectRatio, TemplateId } from '@linetest/contracts';
import { writeFileAtomic } from '../../../infra/atomic-fs.js';
import { sha256 } from '../../../infra/media/scene-files.js';
import { readTemplateFile, templateRoot } from '../registry/template-files.js';

/** 首帧缓存的全部输入。画幅、风格或内容变化都必须使用独立的缓存条目。 */
export interface TemplateThumbnailSpec {
  readonly templateId: TemplateId;
  readonly version: string;
  readonly aspectRatio: AspectRatio;
  readonly styleKitId?: TemplateId;
  readonly contentHash: string;
}

/** 离屏渲染由装配层注入，未接通时只能复用磁盘已有缩略图。 */
export interface TemplateThumbnailCacheOptions {
  readonly cacheDir: string;
  readonly renderFrame?: (spec: TemplateThumbnailSpec) => Promise<Uint8Array | undefined>;
}

const maxBytes = 256 * 1024;
const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function validPng(bytes: Uint8Array) {
  return bytes.length <= maxBytes && signature.every((byte, i) => bytes[i] === byte);
}

function cacheKey({
  templateId,
  version,
  aspectRatio,
  styleKitId,
  contentHash,
}: TemplateThumbnailSpec) {
  // 固定元组次序且只把摘要用作文件名，不能让调用方的字段拼接路径。
  return sha256(JSON.stringify([templateId, version, aspectRatio, styleKitId, contentHash]));
}

/** 主进程仅对外返回 PNG 数据 URL。内存按最近使用顺序保留 200 张，磁盘腐损按未命中处理。 */
export class TemplateThumbnailCache {
  private readonly recent = new Map<string, string>();
  private readonly pending = new Map<string, Promise<string | undefined>>();

  constructor(private readonly options: TemplateThumbnailCacheOptions) {}

  private remember(key: string, url: string) {
    this.recent.delete(key);
    this.recent.set(key, url);
    if (this.recent.size > 200) {
      const oldest = this.recent.keys().next().value;
      if (oldest !== undefined) this.recent.delete(oldest);
    }
    return url;
  }

  /** 刷新目录只读已有结果，避免一次打开目录就为全部画件启动离屏窗口。 */
  getCached(spec: TemplateThumbnailSpec): string | undefined {
    const key = cacheKey(spec);
    const hit = this.recent.get(key);
    if (hit) return this.remember(key, hit);
    try {
      const path = join(templateRoot(this.options.cacheDir), key + '.png');
      if (!lstatSync(path, { throwIfNoEntry: false })) return;
      const bytes = readTemplateFile(path, maxBytes);
      if (validPng(bytes))
        return this.remember(key, 'data:image/png;base64,' + bytes.toString('base64'));
    } catch {
      // 不向快照或日志传递可能带本机路径的读盘异常。
    }
  }

  /** 同一首帧的并发请求共享一次渲染，失败不占缓存，下一次请求可以重试。 */
  async getOrRender(spec: TemplateThumbnailSpec): Promise<string | undefined> {
    const hit = this.getCached(spec);
    if (hit) return hit;
    const key = cacheKey(spec);
    const pending = this.pending.get(key);
    if (pending) return pending;
    const task = this.render(key, spec).finally(() => this.pending.delete(key));
    this.pending.set(key, task);
    return task;
  }

  private async render(key: string, spec: TemplateThumbnailSpec) {
    try {
      const bytes = await this.options.renderFrame?.(spec);
      if (!bytes || !validPng(bytes)) return;
      const root = templateRoot(this.options.cacheDir);
      mkdirSync(root, { recursive: true, mode: 0o700 });
      const path = join(root, key + '.png');
      const entry = lstatSync(path, { throwIfNoEntry: false });
      if (entry && (!entry.isFile() || entry.nlink !== 1)) return;
      // 原子替换成功后才发布到内存，不能用一次内存命中掩盖落盘失败。
      writeFileAtomic(path, bytes);
      return this.remember(key, 'data:image/png;base64,' + Buffer.from(bytes).toString('base64'));
    } catch {
      // 缩略图不可用不妨碍查看模板，渲染器或文件系统报错不跨边界。
      return undefined;
    }
  }
}
