import { isPluginError, PluginRegistry, type MediaSourcePlugin } from '@linetest/plugin-sdk';
import { describe, expect, it } from 'vitest';
import { createSampleBrandPluginModule } from './index.ts';
import { SAMPLE_PLUGIN_MANIFEST } from './manifest.ts';

describe('sample-brand-assets external plugin example', () => {
  it('supports lazy registration, tool invocation, controlled errors, and LIFO cleanup', async () => {
    const cleanupOrder: string[] = [];
    const logs: string[] = [];
    const registry = new PluginRegistry();
    const pluginModule = createSampleBrandPluginModule({
      onCleanup: (step) => cleanupOrder.push(step),
    });

    const manifest = await registry.registerModule(pluginModule, {
      settings: { titlePrefix: '[演示] ' },
      logger: {
        info: (msg) => logs.push(msg),
        warn: (msg) => logs.push(msg),
        error: (msg) => logs.push(msg),
      },
    });

    expect(manifest.id).toBe(SAMPLE_PLUGIN_MANIFEST.id);
    // 声明的是按需激活事件，注册阶段不应触发 activate，也不提前暴露工具。
    expect(registry.listManifests().map((item) => item.id)).toEqual([SAMPLE_PLUGIN_MANIFEST.id]);
    expect(registry.listAgentTools()).toHaveLength(0);

    const instance = (await registry.activateModule(manifest.id)) as MediaSourcePlugin;
    expect(logs).toContain('示例品牌素材插件已激活');

    const tools = registry.listAgentTools();
    expect(tools.map((tool) => tool.name)).toEqual(['search_brand_assets']);

    const controller = new AbortController();
    const toolResult = await tools[0]?.invoke(
      { query: 'logo' },
      { signal: controller.signal },
    );
    expect(toolResult).toEqual({
      items: [{ id: 'brand-logo-dark', title: '[演示] 深色品牌标识', kind: 'image' }],
    });

    const media = await instance.fetch('brand-logo-dark', controller.signal);
    expect(media.filename).toBe('brand-logo-dark.svg');
    expect(media.kind).toBe('image');
    expect(media.bytes.byteLength).toBeGreaterThan(0);

    await expect(instance.fetch('missing-asset', controller.signal)).rejects.toSatisfy(
      (error: unknown) => isPluginError(error) && error.code === 'UNSUPPORTED',
    );

    const aborted = new AbortController();
    aborted.abort();
    await expect(instance.search('logo', aborted.signal)).rejects.toSatisfy(
      (error: unknown) => isPluginError(error) && error.code === 'CANCELLED',
    );

    await registry.uninstall(manifest.id);
    expect(registry.listAgentTools()).toHaveLength(0);
    expect(cleanupOrder).toEqual(['disposable:catalog', 'plugin:dispose', 'module:deactivate']);
  });
});
