import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  PluginError,
  PluginRegistry,
  SDK_API_VERSION,
  definePluginModule,
  isCompatibleApiVersion,
  isPluginError,
  validatePluginManifest,
  type PluginManifest,
} from '../src/index.js';

function sampleManifest(overrides: Partial<PluginManifest> = {}): PluginManifest {
  return {
    id: 'demo_media',
    name: '示例素材插件',
    version: '1.0.0',
    apiVersion: '^1.0',
    description: '用于验证声明式清单与生命周期隔离的测试插件。',
    permissions: ['network'],
    activationEvents: ['onMediaSearch'],
    contributes: { slots: ['media_source'], tools: ['demo_search'] },
    ...overrides,
  };
}

describe('PluginManifest 与 SDK 版本兼容校验', () => {
  it('主版本相同且宿主次版本不低于声明值时兼容，跨主版本或高于宿主次版本时拒绝', () => {
    expect(isCompatibleApiVersion('^1.0', '1.0.0')).toBe(true);
    expect(isCompatibleApiVersion('1.0.0', '1.2.0')).toBe(true);
    expect(isCompatibleApiVersion('^1.3', '1.2.0')).toBe(false);
    expect(isCompatibleApiVersion('^2.0', '1.9.0')).toBe(false);
    expect(isCompatibleApiVersion('invalid', '1.0.0')).toBe(false);
  });

  it('清单非法或 SDK 版本不兼容时抛出结构化 PluginError', () => {
    const valid = validatePluginManifest(sampleManifest());
    expect(valid.id).toBe('demo_media');

    try {
      validatePluginManifest({ id: 'bad' });
      expect.unreachable('应拒绝缺字段清单');
    } catch (error) {
      expect(isPluginError(error)).toBe(true);
      expect((error as PluginError).code).toBe('MANIFEST_INVALID');
    }

    try {
      validatePluginManifest(sampleManifest({ apiVersion: '^2.0' }));
      expect.unreachable('应拒绝不兼容主版本');
    } catch (error) {
      expect(isPluginError(error)).toBe(true);
      expect((error as PluginError).code).toBe('API_INCOMPATIBLE');
      expect((error as PluginError).pluginId).toBe('demo_media');
    }
  });

  it('RATE_LIMITED 默认可重试，其余错误默认不自动重试', () => {
    expect(new PluginError('RATE_LIMITED', '限流').retryable).toBe(true);
    expect(new PluginError('AUTH_FAILED', '鉴权失败').retryable).toBe(false);
    expect(new PluginError('AUTH_FAILED', '可重连', { retryable: true }).retryable).toBe(true);
  });
});

describe('PluginModule 声明式生命周期与资源逆序回收', () => {
  it('按 activationEvents 延迟激活，并按 LIFO 顺序执行 disposables、dispose 与 deactivate', async () => {
    const events: string[] = [];
    const activate = vi.fn((ctx) => {
      events.push(`activate:${ctx.apiVersion}:${String(ctx.getSetting('endpoint'))}`);
      ctx.registerDisposable({
        dispose: () => {
          events.push('disposable:1');
        },
      });
      ctx.registerDisposable({
        dispose: () => {
          events.push('disposable:2');
        },
      });
      return {
        id: 'demo_media',
        kind: 'media_source' as const,
        tools: [
          {
            name: 'demo_search',
            description: '搜索示例素材',
            inputSchema: z.strictObject({ q: z.string() }),
            outputSchema: z.strictObject({ ok: z.boolean() }),
            async execute() {
              return { ok: true };
            },
          },
        ],
        async search() {
          return [];
        },
        async fetch() {
          return { filename: 'a.png', kind: 'image' as const, bytes: new Uint8Array([1]) };
        },
        dispose: () => {
          events.push('plugin:dispose');
        },
      };
    });

    const mod = definePluginModule({
      manifest: sampleManifest(),
      activate,
      deactivate: () => {
        events.push('module:deactivate');
      },
    });

    const registry = new PluginRegistry();
    await registry.registerModule(mod, { settings: { endpoint: 'https://demo.test' } });
    // 非 onStartup 模块不会在注册期立即激活，但清单已可见。
    expect(activate).not.toHaveBeenCalled();
    expect(registry.listManifests().map((m) => m.id)).toEqual(['demo_media']);
    expect(registry.listAgentTools()).toEqual([]);

    await registry.activateModule('demo_media');
    expect(activate).toHaveBeenCalledOnce();
    expect(registry.listAgentTools().map((t) => t.name)).toEqual(['demo_search']);

    await registry.uninstall('demo_media');
    expect(events).toEqual([
      `activate:${SDK_API_VERSION}:https://demo.test`,
      'disposable:2',
      'disposable:1',
      'plugin:dispose',
      'module:deactivate',
    ]);
    expect(registry.listManifests()).toEqual([]);
  });

  it('含 onStartup 的模块注册即激活，槽位越权时回滚已登记资源并抛 MANIFEST_INVALID', async () => {
    const cleaned = vi.fn();
    const badModule = definePluginModule({
      manifest: sampleManifest({
        id: 'bad_slot',
        activationEvents: ['onStartup'],
        contributes: { slots: ['media_source'] },
      }),
      activate(ctx) {
        ctx.registerDisposable({ dispose: cleaned });
        return {
          id: 'bad_slot',
          kind: 'scene_pack',
          tools: [],
          async prepare(scene) {
            return scene;
          },
          evalFrame() {
            return '<svg/>';
          },
        };
      },
    });

    const registry = new PluginRegistry();
    await expect(registry.registerModule(badModule)).rejects.toMatchObject({
      code: 'MANIFEST_INVALID',
    });
    expect(cleaned).toHaveBeenCalledOnce();
    expect(registry.listAgentTools()).toEqual([]);
  });
});
