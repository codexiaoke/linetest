import { expect, it } from 'vitest';
import { BuiltinProviderAccountSchema } from '@linetest/contracts';
import { ProviderRegistry, VisionHelper } from '../builtin/engine/index.js';
import { TestWorker } from './director-worker-fixture.js';

it('文字导演由辅助视觉模型按图库编号看图，视觉主模型直接看图，原始字节不进入文字回执', async () => {
  const model = { id: 'text', supportsImages: false, reasoning: false, contextWindow: 32000 };
  const account = BuiltinProviderAccountSchema.parse({
    id: 'provider',
    name: '测试',
    provider: 'custom',
    apiKey: 'synthetic',
    baseUrl: 'https://example.invalid',
    customModels: [model, { ...model, id: 'image', supportsImages: true }],
  });
  const route = new ProviderRegistry({ builtinProviders: [account] });
  const worker = new TestWorker(() => {});
  const helper = new VisionHelper(worker, route, 'test', (text) => text);
  const image = { type: 'image' as const, mimeType: 'image/jpeg', data: 'QUJD' };
  const summary = { type: 'text' as const, text: '{"contactSheet":true}' };
  const result = await helper.result('search_stock_media', [image, summary]);
  expect(worker.images[0]?.images).toEqual([image]);
  expect(worker.images[0]?.prompt).toContain('图库拼图');
  expect(result).toEqual([
    summary,
    { type: 'text', text: expect.stringContaining('主体位于右侧') },
  ]);
  route.configure('model', 'provider/image');
  expect(await helper.result('search_wikimedia_media', [image, summary])).toEqual([image, summary]);
  expect(worker.images).toHaveLength(1);
});
