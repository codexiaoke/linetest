import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { reviewCost } from './film-review-cost.ts';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const start = { type: 'event_msg', payload: { type: 'task_started' } };
const finish = { type: 'event_msg', payload: { type: 'task_complete' } };
function event(total: Record<string, number>) {
  return {
    type: 'event_msg',
    payload: { type: 'token_count', info: { total_token_usage: total } },
  };
}
function log(...events: unknown[]) {
  const dir = mkdtempSync(join(tmpdir(), 'lt-review-cost-'));
  dirs.push(dir);
  const file = join(dir, 'review.jsonl');
  writeFileSync(file, events.map((e) => JSON.stringify(e)).join('\n'));
  return file;
}
it('只取最后累计用量，同一次调用的多张图独立计数，不重复计入缓存和推理', async () => {
  const tokens = event({
    input_tokens: 230,
    cached_input_tokens: 180,
    output_tokens: 35,
    reasoning_output_tokens: 9,
  });
  const output = [
    { type: 'input_text', text: 'private' },
    { type: 'input_image' },
    { type: 'input_image' },
  ];
  const file = log(
    start,
    {
      type: 'response_item',
      payload: { type: 'message', role: 'user', content: [{ type: 'input_image' }] },
    },
    event({ input_tokens: 20, output_tokens: 3 }),
    { type: 'response_item', payload: { type: 'custom_tool_call_output', output } },
    tokens,
    tokens,
    finish,
  );
  expect(await reviewCost(file)).toEqual({
    input: 230,
    cached: 180,
    uncached: 50,
    output: 35,
    total: 265,
    imageBlocks: 3,
    promptImages: 1,
    modelSteps: 2,
    firstInput: 20,
  });
});
it('缺少缓存口径时不估算，未完成、混合多轮和无效计数不得用于对比', async () => {
  const tokens = event({ input_tokens: 10, output_tokens: 5 });
  expect(await reviewCost(log(start, tokens, finish))).toMatchObject({
    cached: null,
    uncached: null,
  });
  for (const file of [
    log(start, tokens),
    log(start, finish),
    log(start, tokens, finish, start, tokens, finish),
    log(start, event({ input_tokens: 12, cached_input_tokens: 13, output_tokens: 5 }), finish),
  ]) {
    await expect(reviewCost(file)).rejects.toThrow();
  }
});
