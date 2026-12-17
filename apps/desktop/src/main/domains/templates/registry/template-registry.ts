import {
  ComponentTemplateMetaSchema,
  createEmptyTemplateCatalogSnapshot,
  DirectorBlueprintSchema,
  HTML_BUILTIN_RUNTIME_VERSION,
  SCENE_TEMPLATE_RUNTIME_VERSION,
  StyleKitSchema,
  TemplateCatalogSnapshotSchema,
  type ComponentTemplateMeta,
  type DirectorBlueprint,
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
type Blueprint = TemplateCatalogSnapshot['blueprints'][number];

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
    const blueprints: DirectorBlueprint[] = [];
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
      blueprints.push(...select(catalog.blueprints));
    }
    const hydratedComponents = components.map((meta) => this.withThumbnail(meta, styleKits));
    const hydratedBlueprints = blueprints.map((meta) => this.withThumbnail(meta, styleKits));
    const next = TemplateCatalogSnapshotSchema.parse({
      components: hydratedComponents,
      styleKits,
      blueprints: hydratedBlueprints,
      updatedAt: new Date().toISOString(),
    });
    if (revision === this.revision) this.current = next;
    return this.current;
  }

  /** 目录与离屏请求必须使用同一首帧规格；源码、运行时版本或配方关联色板变化均使旧缓存失效。 */
  thumbnailSpec(
    meta: Component | Blueprint,
    styleKits: readonly { readonly id: TemplateId; readonly visualTheme: unknown }[] = this.current
      .styleKits,
  ): TemplateThumbnailSpec {
    const sourceHash =
      meta.source === 'user' && 'runtime' in meta
        ? this.userProvider?.componentSourceHash(meta.id)
        : undefined;
    const runtimeVersion =
      'runtime' in meta
        ? (meta.runtimeVersion ??
          (meta.runtime === 'html' ? HTML_BUILTIN_RUNTIME_VERSION : SCENE_TEMPLATE_RUNTIME_VERSION))
        : [HTML_BUILTIN_RUNTIME_VERSION, SCENE_TEMPLATE_RUNTIME_VERSION];
    const linkedStyleTheme =
      'defaultStyleKitId' in meta
        ? styleKits.find((kit) => kit.id === meta.defaultStyleKitId)?.visualTheme
        : undefined;
    // 在计算摘要前统一清单字段顺序和缺省值，避免同一份数据经过快照解析后无法命中。
    const content =
      'runtime' in meta
        ? ComponentTemplateMetaSchema.parse(meta)
        : DirectorBlueprintSchema.parse(meta);
    delete content.thumbnailDataUrl;
    const contentHash = sha256(
      JSON.stringify([content, sourceHash, runtimeVersion, linkedStyleTheme]),
    );
    if ('defaultAspectRatio' in meta)
      return {
        templateId: meta.id,
        version: meta.version,
        aspectRatio: meta.defaultAspectRatio,
        styleKitId: meta.defaultStyleKitId,
        contentHash,
      };
    return {
      templateId: meta.id,
      version: meta.version,
      aspectRatio: meta.supportedAspectRatios[0] ?? '16:9',
      contentHash,
    };
  }

  private withThumbnail<T extends ComponentTemplateMeta | DirectorBlueprint>(
    meta: T,
    styleKits: readonly { readonly id: TemplateId; readonly visualTheme: unknown }[],
  ): T {
    const thumbnailDataUrl = this.options.thumbnailCache?.getCached(
      this.thumbnailSpec(meta, styleKits),
    );
    return thumbnailDataUrl ? { ...meta, thumbnailDataUrl } : meta;
  }

  /** 初次刷新前返回空目录。快照契约递归冻结所有条目和默认参数。 */
  snapshot(): TemplateCatalogSnapshot {
    return this.current;
  }

  /** 先在三层活跃目录中分词筛选、相关性打分与均衡召回，总数始终包含未返回的匹配项。 */
  search(input: TemplateSearchInput) {
    return searchTemplateCatalog(this.current, input);
  }

  /** 只有显式查看才复制完整参数与配方，目录本身保持不可变；缺省 kind 时依次按画件/风格/配方解析。 */
  inspect(kind: TemplateKind | undefined, id: TemplateId) {
    if (!kind) {
      return this.resolveComponent(id) ?? this.resolveStyleKit(id) ?? this.resolveBlueprint(id);
    }
    switch (kind) {
      case 'component':
        return this.resolveComponent(id);
      case 'style_kit':
        return this.resolveStyleKit(id);
      case 'blueprint':
        return this.resolveBlueprint(id);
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

  /** 返回含全部节拍与导演说明的配方。 */
  resolveBlueprint(id: TemplateId) {
    const item = this.current.blueprints.find((entry) => entry.id === id);
    return item && DirectorBlueprintSchema.parse(item);
  }

  /** 只准备后续制卡所需的源码和参数，不在此处执行或发布。 */
  materializeComponent(input: MaterializeComponentInput) {
    return materialize(input, this.userProvider, this.options.htmlMaterializer);
  }
}
