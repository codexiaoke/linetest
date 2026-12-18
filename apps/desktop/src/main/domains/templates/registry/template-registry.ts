import {
  ComponentTemplateMetaSchema,
  createEmptyTemplateCatalogSnapshot,
  HTML_BUILTIN_RUNTIME_VERSION,
  SCENE_TEMPLATE_RUNTIME_VERSION,
  StyleKitSchema,
  TemplateCatalogSnapshotSchema,
  type ComponentTemplateMeta,
  type StyleKit,
  type TemplateCatalogProvider,
  type TemplateCatalogSnapshot,
  type TemplateId,
  type TemplateKind,
} from '@linetest/contracts';
import { sha256 } from '../../../infra/media/scene-files.js';
import type { TemplateThumbnailCache, TemplateThumbnailSpec } from '../thumbnails/index.js';
import {
  materialize,
  type HtmlMaterializer,
  type MaterializeComponentInput,
} from './materialize.js';
import { assertPortableMetadata } from './metadata.js';
import {
  searchTemplateCatalog,
  SOURCE_PRIORITY,
  type TemplateSearchInput,
} from './template-search.js';
import { UserTemplateCatalogProvider } from './user-provider.js';

/** 目录读取和画件物化独立注入，未接入的来源只提供真实可用的元数据。 */
export interface TemplateRegistryOptions {
  readonly providers: readonly TemplateCatalogProvider[];
  readonly thumbnailCache?: TemplateThumbnailCache;
  readonly htmlMaterializer?: HtmlMaterializer;
  readonly userProvider?: UserTemplateCatalogProvider;
}

type Component = TemplateCatalogSnapshot['components'][number];

/** 同一 ID 只发布优先级最高的条目，来源由提供器决定，清单不能自行抢占优先级。 */
export class TemplateRegistry {
  private current = createEmptyTemplateCatalogSnapshot();
  private revision = 0;
  private readonly userProvider: UserTemplateCatalogProvider | undefined;

  constructor(private readonly options: TemplateRegistryOptions) {
    this.userProvider =
      options.userProvider ??
      options.providers.find(
        (provider): provider is UserTemplateCatalogProvider =>
          provider instanceof UserTemplateCatalogProvider,
      );
  }

  /** 并行读取、按来源稳定合并。完整校验成功才替换快照，耗时更久的旧刷新不能倒灌。 */
  async refresh(): Promise<TemplateCatalogSnapshot> {
    const revision = ++this.revision;
    const sources = await Promise.all(
      this.options.providers.map(async (provider) => ({
        source: provider.source,
        catalog: await provider.listTemplates(),
      })),
    );
    const seen = new Set<TemplateId>();
    const components: ComponentTemplateMeta[] = [];
    const styleKits: StyleKit[] = [];
    for (const { source, catalog } of sources.sort(
      (a, b) => SOURCE_PRIORITY[a.source] - SOURCE_PRIORITY[b.source],
    )) {
      const select = <T extends { id: TemplateId }>(items: readonly T[]) =>
        items.flatMap((item) => {
          if (seen.has(item.id)) return [];
          const entry = { ...item, source };
          assertPortableMetadata(entry);
          seen.add(item.id);
          return [entry];
        });
      components.push(...select(catalog.components));
      styleKits.push(...select(catalog.styleKits));
    }
    const hydratedComponents = components.map((meta) => this.withThumbnail(meta));
    const next = TemplateCatalogSnapshotSchema.parse({
      components: hydratedComponents,
      styleKits,
      updatedAt: new Date().toISOString(),
    });
    if (revision === this.revision) this.current = next;
    return this.current;
  }

  /** 目录与离屏请求共用首帧规格，画件源码或运行时变化均使旧缓存失效。 */
  thumbnailSpec(meta: Component): TemplateThumbnailSpec {
    const sourceHash =
      meta.source === 'user' ? this.userProvider?.componentSourceHash(meta.id) : undefined;
    const runtimeVersion =
      meta.runtimeVersion ??
      (meta.runtime === 'html' ? HTML_BUILTIN_RUNTIME_VERSION : SCENE_TEMPLATE_RUNTIME_VERSION);
    // 统一清单字段顺序和缺省值，缩略图本身不参与摘要。
    const content = ComponentTemplateMetaSchema.parse(meta);
    delete content.thumbnailDataUrl;
    return {
      templateId: meta.id,
      version: meta.version,
      aspectRatio: meta.supportedAspectRatios[0] ?? '16:9',
      contentHash: sha256(JSON.stringify([content, sourceHash, runtimeVersion])),
    };
  }

  private withThumbnail(meta: ComponentTemplateMeta) {
    const thumbnailDataUrl = this.options.thumbnailCache?.getCached(this.thumbnailSpec(meta));
    return thumbnailDataUrl ? { ...meta, thumbnailDataUrl } : meta;
  }

  /** 初次刷新前返回空目录。快照契约递归冻结所有条目和默认参数。 */
  snapshot(): TemplateCatalogSnapshot {
    return this.current;
  }

  /** 先在活跃目录中分词筛选、相关性打分与均衡召回，总数始终包含未返回的匹配项。 */
  search(input: TemplateSearchInput) {
    return searchTemplateCatalog(this.current, input);
  }

  /** 只有显式查看才复制完整参数，目录本身保持不可变；缺省 kind 时依次按画件或风格解析。 */
  inspect(kind: TemplateKind | undefined, id: TemplateId) {
    if (!kind) {
      return this.resolveComponent(id) ?? this.resolveStyleKit(id);
    }
    switch (kind) {
      case 'component':
        return this.resolveComponent(id);
      case 'style_kit':
        return this.resolveStyleKit(id);
    }
  }

  /** 未登记的画件不推断其所属来源。 */
  resolveComponent(id: TemplateId) {
    const item = this.current.components.find((entry) => entry.id === id);
    return item && ComponentTemplateMetaSchema.parse(item);
  }

  /** 风格包缺失时不替换为内置默认风格。 */
  resolveStyleKit(id: TemplateId) {
    const item = this.current.styleKits.find((entry) => entry.id === id);
    return item && StyleKitSchema.parse(item);
  }

  /** 只准备后续制卡所需的源码和参数，不在此处执行或发布。 */
  materializeComponent(input: MaterializeComponentInput) {
    return materialize(input, this.userProvider, this.options.htmlMaterializer);
  }
}
