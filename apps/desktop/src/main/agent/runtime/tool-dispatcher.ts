import {
  BuiltinDirectorToolSchemas,
  VideoToolSchemas,
  type BuiltinDirectorToolName,
  type VideoToolName,
} from '@linetest/contracts';
import { z } from 'zod';
import { directorInput } from './director-input.js';
import type { DirectorWorkPort } from './director-runtime.js';
import {
  compactContent,
  compactRemoteContent,
  directorTools,
  publicFailure,
  type ToolBlock,
  type DirectorTool,
} from './tool-content.js';
import { extractQualitySignals, QualityTracker } from './quality-signals.js';

const reads = new Set([
  'inspect_work',
  'preview_canvas',
  'export_work',
  'web_search',
  'web_fetch',
  'orchestrator_capabilities',
  'delegate_task',
  'task_status',
  'task_cancel',
]);
function isRead({ name, args }: DirectorToolCall) {
  if (name !== 'inspect_media') return reads.has(name);
  return (
    !!args &&
    typeof args === 'object' &&
    !('importFrom' in args || 'visualNote' in args || 'shotNotes' in args)
  );
}
const writers = new Map<string, Promise<void>>();

/** 同一作品不同对话共用写队列，完成后立即释放目录引用。 */
function serialize<T>(directory: string, run: () => Promise<T>) {
  const result = (writers.get(directory) ?? Promise.resolve()).then(run);
  const pending = result.then(
    () => {},
    () => {},
  );
  writers.set(directory, pending);
  void pending.then(() => {
    if (writers.get(directory) === pending) writers.delete(directory);
  });
  return result;
}
export interface DirectorToolCall {
  callId: string;
  name: string;
  args: unknown;
}
export interface DirectorToolResult {
  callId: string;
  content: ToolBlock[];
  isError: boolean;
  quality: ReturnType<typeof extractQualitySignals>;
}
function checked(schema: z.ZodType, input: unknown) {
  const parsed = schema.safeParse(input, { error: z.locales.zhCN().localeError });
  if (parsed.success) return parsed.data;
  throw new Error(
    '参数校验失败，请检查 ' +
      parsed.error.issues
        .slice(0, 6)
        .map((issue) => issue.path.join('.') + ' ' + issue.message)
        .join('，'),
  );
}

/** 每轮一个派发器。收到单个端口事件就登记屏障，连续读共享前一写屏障，写须等待此前全部读。 */
export class ToolDispatcher {
  readonly tools;
  private readonly results = new Map<string, Promise<DirectorToolResult>>();
  private readonly revisions = new QualityTracker();
  private writeBarrier = Promise.resolve();
  private readBatch: Promise<DirectorToolResult>[] = [];
  constructor(
    private readonly work: DirectorWorkPort,
    private readonly conversationId: string,
    private readonly clean: (text: string) => string = (text) => text,
    private readonly options: {
      tools?: DirectorTool[];
      withoutImages?: (name: VideoToolName, value: unknown) => unknown;
    } = {},
  ) {
    this.tools = options.tools ?? directorTools(work.listPluginTools(), clean);
  }
  dispatchBatch(calls: DirectorToolCall[], signal: AbortSignal) {
    return Promise.all(calls.map((call) => this.dispatch(call, signal)));
  }
  dispatch(call: DirectorToolCall, signal: AbortSignal) {
    const old = this.results.get(call.callId);
    if (old) return old;
    const run = () => this.run(call, signal);
    let pending: Promise<DirectorToolResult>;
    if (isRead(call)) {
      pending = this.writeBarrier.then(run);
      this.readBatch.push(pending);
    } else {
      const ready = Promise.all([this.writeBarrier, ...this.readBatch]);
      this.readBatch = [];
      pending = serialize(this.work.workDirectory, () => ready.then(run));
      this.writeBarrier = pending.then(
        () => {},
        () => {},
      );
    }
    this.results.set(call.callId, pending);
    return pending;
  }

  private async run(call: DirectorToolCall, signal: AbortSignal): Promise<DirectorToolResult> {
    const { callId, name, args } = call;
    try {
      signal.throwIfAborted();
      const video = Object.hasOwn(VideoToolSchemas, name);
      const prepared = video
        ? directorInput(name as VideoToolName, args, this.work, this.conversationId)
        : undefined;
      const value = prepared
        ? await this.video(name as VideoToolName, prepared.input, signal)
        : await this.extra(name, args, signal);
      const quality = extractQualitySignals(name, args, value);
      const compact =
        video && this.options.withoutImages
          ? this.options.withoutImages(name as VideoToolName, value)
          : value;
      const remoteWeb = name === 'web_search' || name === 'web_fetch';
      const content = remoteWeb
        ? compactRemoteContent(compact, this.clean)
        : compactContent(compact, this.clean, video, !this.options.withoutImages);
      if (prepared?.note) content.push({ type: 'text', text: prepared.note });
      if (name === 'write_scene') this.revisions.observe(quality);
      if (quality.hard.length)
        content.push({
          type: 'text',
          text:
            '需修复问题：' +
            quality.hard.join('、') +
            '（请通过新修改卡修复，尊重定稿锁，不要撤销已接受卡；无法修复时如实说明）',
        });
      if (quality.advice.length)
        content.push({
          type: 'text',
          text: '可选建议（无需强制修改） ' + quality.advice.join('、'),
        });
      return { callId, content, isError: false, quality };
    } catch (error) {
      const text = publicFailure(error, this.clean);
      return {
        callId,
        content: [{ type: 'text', text }],
        isError: true,
        quality: extractQualitySignals(name, args, { message: text }),
      };
    }
  }
  private async video(
    name: VideoToolName,
    input: ReturnType<typeof directorInput>['input'],
    signal: AbortSignal,
  ) {
    if (
      name === 'ask_user' &&
      'kind' in input &&
      input.kind === 'form' &&
      this.work.getPermissionMode() === 'full_access'
    ) {
      return VideoToolSchemas.ask_user.output.parse({
        skipped: true,
        mode: 'full_access',
        message: '完全访问模式，请按合理默认方案自主推进，不要打断用户。',
      });
    }
    return this.work.executeVideoTool(name, input, signal, this.conversationId);
  }
  private async extra(name: string, args: unknown, signal: AbortSignal) {
    if (Object.hasOwn(BuiltinDirectorToolSchemas, name))
      return this.native(name as BuiltinDirectorToolName, args, signal);
    const plugin = this.work.listPluginTools().find((tool) => tool.name === name);
    if (!plugin || !this.work.executePluginTool || !this.tools.some((t) => t.name === name))
      throw new Error('插件工具未启用');
    return this.work.executePluginTool(
      name,
      checked(plugin.inputSchema, args),
      signal,
      this.conversationId,
    );
  }
  private async native(name: BuiltinDirectorToolName, args: unknown, signal: AbortSignal) {
    const input = checked(BuiltinDirectorToolSchemas[name].input, args);
    if (name === 'update_plan') {
      const { entries } = BuiltinDirectorToolSchemas.update_plan.input.parse(input);
      this.work.log.setConversationPlan(
        this.conversationId,
        entries.map((entry) => ({ ...entry, content: this.clean(entry.content) })),
      );
      return { updated: true, count: entries.length };
    }
    if (!this.work.getWebResearchConfig().enabled)
      throw new Error('联网查资料已关闭，请使用已有资料并说明限制。');
    if (!this.work.executeWebTool) throw new Error('当前工作台未接入联网查资料。');
    const output = await this.work.executeWebTool(name, input, signal);
    return BuiltinDirectorToolSchemas[name].output.parse(output);
  }
}
