// 只分析显式提供的 Codex 审片会话，不枚举用户目录，也不输出原始消息、图片或身份信息。
import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function count(value: unknown) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function usage(value: unknown) {
  const raw = record(value);
  const input = count(raw.input_tokens);
  const cached = count(raw.cached_input_tokens);
  const output = count(raw.output_tokens);
  if (input === null || output === null || (cached !== null && cached > input))
    throw new Error('会话 token 用量无效');
  // 缓存命中已包含在输入里，推理也已计入输出。缺少缓存细项时不能把全部输入当成未命中。
  return {
    input,
    cached,
    uncached: cached === null ? null : input - cached,
    output,
    total: input + output,
  };
}

function images(blocks: unknown) {
  return Array.isArray(blocks)
    ? blocks.filter((block) => record(block).type === 'input_image').length
    : 0;
}

function promptImageCount(payload: Record<string, unknown>) {
  return payload.type === 'message' && payload.role === 'user' ? images(payload.content) : 0;
}

/** 每份记录对应一次独立审片会话。读取最终累计值，避免每次工具调用后重复累加前缀。 */
export async function reviewCost(file: string) {
  const input = createReadStream(file);
  const lines = createInterface({ input, crlfDelay: Infinity });
  let tokens: ReturnType<typeof usage> | undefined;
  let toolImages = 0;
  let promptImages = 0;
  const inputs = new Set<number>();
  let completed = false;
  let turns = 0;
  try {
    for await (const line of lines) {
      if (!line.trim()) continue;
      const event = record(JSON.parse(line));
      const payload = record(event.payload);
      if (event.type === 'response_item') {
        toolImages += images(payload.output);
        promptImages += promptImageCount(payload);
      }
      if (event.type !== 'event_msg') continue;
      if (payload.type === 'task_started') turns++;
      if (payload.type === 'task_complete') completed = true;
      if (payload.type !== 'token_count') continue;
      const total = record(payload.info).total_token_usage;
      if (total == null) continue;
      tokens = usage(total);
      // 单次模型请求可能重复上报累计用量。按不同的非零累计输入计步，不用工具数推断。
      if (tokens.input > 0) inputs.add(tokens.input);
    }
  } catch {
    throw new Error('无法读取用量，请检查会话文件和 token 字段。');
  } finally {
    lines.close();
    input.destroy();
  }
  if (turns !== 1 || !completed) throw new Error('请选择仅含一轮已完成审片的独立会话。');
  if (!tokens) throw new Error('通道没有返回累计 token 用量。');
  return {
    ...tokens,
    imageBlocks: promptImages + toolImages,
    promptImages,
    modelSteps: inputs.size,
    firstInput: inputs.values().next().value,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const files = process.argv.slice(2);
  if (!files.length) {
    console.error('用法：node scripts/eval/film-review-cost.ts <审片会话.jsonl> ...');
    process.exitCode = 1;
  }
  for (const [index, file] of files.entries()) {
    try {
      console.log(JSON.stringify({ sample: index + 1, ...(await reviewCost(file)) }));
    } catch {
      console.error(
        `样本 ${index + 1} 无法统计。请提供单轮已结束、含累计 token 用量的 Codex 会话。`,
      );
      process.exitCode = 1;
    }
  }
}
