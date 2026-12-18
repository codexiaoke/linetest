import { BUILTIN_STYLE_KITS, TemplateCatalogSnapshotSchema } from '@linetest/contracts';

/** 同时提供内置与个人条目，验证两者在首页和模板弹窗的可见范围。 */
export const recipe = {
  id: 'demo',
  source: 'builtin',
  version: '1.0.0',
  license: 'MIT',
  name: '新品登场',
  tagline: '展示卖点',
  description: '产品短片',
  tags: [],
  genre: 'product_demo',
  defaultAspectRatio: '9:16',
  supportedAspectRatios: ['9:16', '16:9'],
  defaultStyleKitId: 'style_deep_space',
  recommendedComponentIds: ['html_bento_showcase'],
  beats: [{ role: 'hook', label: '开场', targetSeconds: 3, note: '展示产品' }],
  directorNotes: '近景',
  examplePrompt: '介绍我的新相机',
};
export const thumbnailDataUrl = 'data:image/png;base64,AQID';
export const templates = TemplateCatalogSnapshotSchema.parse({
  components: [],
  styleKits: BUILTIN_STYLE_KITS,
  blueprints: [
    recipe,
    { ...recipe, source: 'user', genre: 'vlog', id: 'tour', name: '漫游', thumbnailDataUrl },
  ],
});
