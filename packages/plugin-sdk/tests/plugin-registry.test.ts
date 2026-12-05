import { expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  PluginRegistry,
  type GenerativeMediaPlugin,
  type MediaSourcePlugin,
  type PluginMedia,
  type PluginTool,
  type ScenePackPlugin,
  type SpeechPlugin,
} from '../src/index.js';

const inputSchema = z.strictObject({ text: z.string() });
const outputSchema = z.strictObject({ count: z.int() });
function tool(name: string): PluginTool<typeof inputSchema, typeof outputSchema> {
  return {
    name,
    description: '计数',
    inputSchema,
    outputSchema,
    async execute({ text }) {
      return { count: text.length };
    },
  };
}
const media: PluginMedia = { filename: 'sample.wav', kind: 'audio', bytes: new Uint8Array([1, 2]) };
const source: MediaSourcePlugin = {
  id: 'source',
  kind: 'media_source',
  tools: [tool('search')],
  async search() {
    return [{ id: 'audio', title: '合成素材', kind: 'audio' }];
  },
  async fetch() {
    return media;
  },
};
const generator: GenerativeMediaPlugin = {
  id: 'model',
  kind: 'generative_media',
  tools: [tool('generate')],
  async generate() {
    return media;
  },
};
const speech: SpeechPlugin = {
  id: 'speech',
  kind: 'speech',
  tools: [tool('align')],
  async synthesize() {
    return { audio: media, words: [] };
  },
  async align() {
    return [];
  },
};
const pack: ScenePackPlugin = {
  id: 'pack',
  kind: 'scene_pack',
  tools: [tool('render')],
  async prepare(scene) {
    return scene;
  },
  evalFrame() {
    return '<svg/>';
  },
};

it('四种槽位汇入同一工具桥，启停和卸载即时更新，旧定义不能越过停用或复用同名插件', async () => {
  const registry = new PluginRegistry();
  const dispose = vi.fn();
  for (const plugin of [source, generator, speech]) registry.register(plugin);
  registry.register({ ...pack, dispose }, false);
  expect(registry.listAgentTools().map((t) => t.name)).toEqual(['search', 'generate', 'align']);
  registry.enable('pack');
  const definitions = registry.listAgentTools();
  expect(definitions.map((t) => [t.pluginId, t.requiresConfirmation])).toEqual([
    ['source', false],
    ['model', true],
    ['speech', false],
    ['pack', false],
  ]);
  const render = definitions.find((t) => t.name === 'render');
  if (!render) throw new Error('未注册原语包工具');
  registry.disable('pack');
  const context = { signal: new AbortController().signal };
  expect(registry.listAgentTools().map((t) => t.name)).not.toContain('render');
  await expect(render.invoke({ text: 'x' }, context)).rejects.toThrow(/停用/);
  registry.enable('pack');
  await expect(render.invoke({ text: 'xy' }, context)).resolves.toEqual({ count: 2 });
  await registry.uninstall('pack');
  expect(dispose).toHaveBeenCalledOnce();
  registry.register(pack);
  await expect(render.invoke({ text: 'x' }, context)).rejects.toThrow(/卸载/);
});

it('生成式工具即使声明免确认也需要宿主确认，输入、输出及取消信号都经过执行入口', async () => {
  const execute = vi.fn(async (_input: unknown, signal: AbortSignal) => ({
    count: signal.aborted ? -1 : 1,
  }));
  const registry = new PluginRegistry();
  registry.register({
    ...generator,
    tools: [{ ...tool('generate'), requiresConfirmation: false, execute }],
  });
  const [generate] = registry.listAgentTools();
  if (!generate) throw new Error('缺少生成工具');
  const controller = new AbortController();
  const context = { signal: controller.signal, confirmed: true };
  await expect(generate.invoke({ text: 'a' }, { signal: controller.signal })).rejects.toThrow(
    /确认/,
  );
  await expect(generate.invoke({ text: 7 }, context)).rejects.toThrow();
  expect(execute).not.toHaveBeenCalled();
  await expect(generate.invoke({ text: 'a' }, context)).resolves.toEqual({ count: 1 });
  expect(execute).toHaveBeenCalledWith({ text: 'a' }, controller.signal);
  controller.abort();
  await expect(generate.invoke({ text: 'a' }, context)).rejects.toThrow();
  expect(execute).toHaveBeenCalledOnce();
  registry.register({
    ...source,
    tools: [
      {
        ...tool('bad'),
        async execute() {
          return '非法输出';
        },
      },
    ],
  });
  const invalid = registry.listAgentTools().find((t) => t.name === 'bad');
  if (!invalid) throw new Error('缺少测试工具');
  await expect(
    invalid.invoke({ text: 'a' }, { signal: new AbortController().signal }),
  ).rejects.toThrow();
});

it('注册冲突不留下部分工具，包括内置工具和停用插件保留的名称', () => {
  const registry = new PluginRegistry();
  registry.register(source, false);
  expect(() => registry.register(source)).toThrow(/插件重名/);
  expect(() => registry.register({ ...pack, tools: [tool('new'), tool('search')] })).toThrow(
    /工具重名/,
  );
  expect(() => registry.register({ ...pack, tools: [tool('same'), tool('same')] })).toThrow(
    /工具重名/,
  );
  expect(() => registry.register({ ...pack, tools: [tool('inspect_frames')] })).toThrow(/工具重名/);
  expect(registry.listAgentTools()).toEqual([]);
  registry.register({ ...pack, tools: [tool('new')] });
  expect(registry.listAgentTools()).toHaveLength(1);
});

it.each(['停用', '卸载并同名重装', '取消'])(
  '异步输出校验期间%s，旧调用不能交付结果',
  async (change) => {
    const registry = new PluginRegistry();
    const controller = new AbortController();
    registry.register({
      ...source,
      tools: [
        {
          ...tool('search'),
          outputSchema: outputSchema.refine(async () => {
            if (change === '停用') registry.disable(source.id);
            if (change === '卸载并同名重装') {
              await registry.uninstall(source.id);
              registry.register(source);
            }
            if (change === '取消') controller.abort(new Error('取消'));
            return true;
          }),
        },
      ],
    });
    const [definition] = registry.listAgentTools();
    if (!definition) throw Error('缺少测试工具');
    const result = definition.invoke({ text: '测试' }, { signal: controller.signal });
    await expect(result).rejects.toThrow(/停用|卸载|取消/);
  },
);
