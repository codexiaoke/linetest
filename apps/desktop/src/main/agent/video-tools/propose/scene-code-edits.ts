import type { VideoToolInput } from '@linetest/contracts';
import { inspectedClip, readSceneSource } from '../read/scene-source-reader.js';
import type { ToolContext } from '../tool-context.js';

type Input = VideoToolInput<'write_scene'>;
type Edits = NonNullable<Input['edits']>;

// 只在匹配时折叠 CRLF。把偏移还原后拼接原文，混用换行的文件也不会改动匹配区外的字节。
function sourceOffset(source: string, offset: number) {
  for (let i = source.indexOf('\r\n'); i >= 0 && i < offset; i = source.indexOf('\r\n', i + 2))
    offset++;
  return offset;
}

function uniqueMatch(text: string, find: string, ordinal: number) {
  const first = text.indexOf(find);
  if (first < 0)
    throw new Error(`第 ${ordinal} 处没有找到要替换的内容，请先用 inspect_work 读取当前源码。`);
  // 每次只前进一个字符，重叠的匹配也不能任意选取其一。
  let count = 1;
  for (let i = text.indexOf(find, first + 1); i >= 0; i = text.indexOf(find, i + 1)) count++;
  if (count > 1)
    throw new Error(`第 ${ordinal} 处匹配到 ${count} 处，请把 find 写长一些，确保只出现一次。`);
  return first;
}

function applyEdits(source: string, edits: Edits) {
  const newline = /\r?\n/u.exec(source)?.[0] ?? '\n';
  let code = source;
  for (const [index, edit] of edits.entries()) {
    const find = edit.find.replaceAll('\r\n', '\n');
    const offset = uniqueMatch(code.replaceAll('\r\n', '\n'), find, index + 1);
    const start = sourceOffset(code, offset);
    const end = sourceOffset(code, offset + find.length);
    const replacement = edit.replace.replaceAll(/\r?\n/gu, newline);
    code = code.slice(0, start) + replacement + code.slice(end);
  }
  if (code === source) throw new Error('替换后没有变化，无需提交。');
  return code;
}

/** 只在内存中展开整批替换，任一处失败都不会分配暂存文件或提交修改卡。 */
export function expandSceneEdits(ctx: ToolContext, input: Input): Input {
  if (!input.edits || !input.clipId) return input;
  const { edits, ...fields } = input;
  const { activeTakeObj } = inspectedClip(ctx, input.clipId);
  const payload = activeTakeObj?.payload;
  if (payload?.kind !== 'custom_scene' || payload.templateId)
    throw new Error('这个片段不是代码画面，不能局部修改。');
  // 旧作品缺省运行时按渲染器的 SVG 语义解释。
  const runtime = payload.runtime ?? 'svg';
  if (input.runtime !== undefined && input.runtime !== runtime)
    throw new Error('局部修改不能更换 runtime，请改用 code 重写。');
  const source = readSceneSource(ctx.editor.repo.directory, payload.path);
  return {
    ...fields,
    code: applyEdits(source, edits),
    runtime,
    props: input.props ?? payload.props,
  };
}
