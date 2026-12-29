import {
  VideoToolSchemas,
  type VideoToolInput,
  type BuiltinDirectorToolName,
  type SubagentActivityItem,
  type SubagentReadOnlyVideoToolName,
  type SubagentRole,
} from '@linetest/contracts';
import { parseVideoToolInput } from '../../../acp-bridge/compact-tools.js';
import { compactContent } from '../runtime/tool-content.js';
import type { SubagentActivityTracker, SubagentLiveProgress } from './subagent-tools.js';

export interface SubagentRunInput {
  readonly id: string;
  readonly task: string;
  readonly role?: SubagentRole | undefined;
  readonly reviewSkill?: string;
  /** 未明确委派生效版整片初审时，不得推断检查对象或发送全景。 */
  readonly overview?: boolean | undefined;
  /** 仅在通道保留画布图像时记入本轮复查，不能按原始请求推断取图成功。 */
  readonly recheck?: {
    readonly requests: readonly Pick<
      VideoToolInput<'preview_canvas'>,
      'batch' | 'cardId' | 'planId' | 'aspectRatio'
    >[];
    readonly observe: (value: unknown) => void;
  };
  readonly signal: AbortSignal;
  readonly clean: (text: string) => string;
  readonly onProgress: (update: SubagentLiveProgress) => void;
}

export interface SubagentReadOnlyExecutor {
  readonly webEnabled: boolean;
  readonly callVideoTool: (
    name: SubagentReadOnlyVideoToolName,
    input: unknown,
    signal: AbortSignal,
  ) => Promise<unknown>;
  readonly callWebTool?: (
    name: Exclude<BuiltinDirectorToolName, 'update_plan'>,
    input: unknown,
    signal: AbortSignal,
  ) => Promise<unknown>;
}

export interface SubagentRunResult {
  readonly text: string;
  readonly items: readonly SubagentActivityItem[];
}

type RecheckRequest = NonNullable<SubagentRunInput['recheck']>['requests'][number];

/** 走正常的只读画布与回执压缩路径。轨迹只记参数和文字，图片随本次请求发送。 */
async function firstBatch(
  request: RecheckRequest | { sampleCount: number; strategy: 'uniform' },
  input: SubagentRunInput,
  executor: SubagentReadOnlyExecutor,
  tracker: SubagentActivityTracker,
) {
  const { signal, clean, onProgress } = input;
  const toolCallId = 'review-' + input.id;
  tracker.upsertTool(
    {
      toolCallId,
      name: 'preview_canvas',
      title: '审片首批画面',
      inputText: clean(JSON.stringify(request)),
      status: 'in_progress',
    },
    '正在准备审片画面',
  );
  onProgress(tracker.snapshot());
  try {
    const args = parseVideoToolInput('preview_canvas', request);
    const raw = await executor.callVideoTool('preview_canvas', args, signal);
    signal.throwIfAborted();
    const result = VideoToolSchemas.preview_canvas.output.parse(raw);
    const mode = args.batch ? 'batch' : 'storyboard';
    if (!('frames' in result) || result.mode !== mode || result.imageNotice)
      throw new Error('缺少审片画面');
    // 全景的每帧保留实际秒数、帧号和非空诊断。不把重复的片段标题、源标识、空告警和缓存路径塞进上下文。
    const value =
      mode === 'storyboard'
        ? {
            mode,
            aspectRatio: result.aspectRatio,
            contactSheet: result.contactSheet,
            frames: result.frames.map(({ frameIndex, timeSec, issues }) => ({
              frameIndex,
              timeSec,
              ...(issues.length ? { issues } : {}),
            })),
          }
        : result;
    const content = compactContent(value, clean, true);
    const images = content.filter((b) => b.type === 'image');
    if (images.length !== (args.batch?.length ?? 1)) throw new Error('审片图片不完整');
    const text = content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('\n');
    tracker.upsertTool({ toolCallId, status: 'completed', outputText: text });
    tracker.observePreview('preview_canvas', result);
    return { images, text };
  } catch {
    signal.throwIfAborted();
    tracker.upsertTool({
      toolCallId,
      status: 'failed',
      outputText: '未取得完整画面，审片员可以重新取图。',
    });
    return undefined;
  } finally {
    onProgress(tracker.snapshot());
  }
}

/** 只有通道确认能收图后才准备第一批。余下批次或失败的首批仍由审片员按参数补取。 */
export async function prepareSubagentMessage(
  input: SubagentRunInput,
  supportsImages: boolean,
  executor: SubagentReadOnlyExecutor,
  tracker: SubagentActivityTracker,
) {
  const { task, role, recheck, signal, clean } = input;
  const plain = { text: task, images: [] };
  if (role !== 'review') return plain;
  signal.throwIfAborted();
  if (!recheck) {
    if (!input.overview || !supportsImages) return plain;
    const board = await firstBatch(
      { sampleCount: 12, strategy: 'uniform' },
      input,
      executor,
      tracker,
    );
    return board
      ? {
          text: [
            task,
            '所附图片是本轮 preview_canvas 的生效版全片分镜。先看这张全景，直接补关键局部，不重复取全景。',
            board.text,
          ].join('\n'),
          images: board.images,
        }
      : plain;
  }
  const first = recheck.requests[0];
  if (!first) return plain;
  const batch = supportsImages ? await firstBatch(first, input, executor, tracker) : undefined;
  const pending = recheck.requests.slice(batch ? 1 : 0);
  const parts = [task, '【增量复查】仅检查新版指定时段和衔接。'];
  if (batch) {
    const ranges = first.batch?.flatMap((g) => ('rangeSec' in g ? [g.rangeSec] : []));
    parts.push(
      '所附图片来自本轮 preview_canvas，按 sheets 顺序查看，无需重取。对应区间（秒）' +
        JSON.stringify(ranges),
      batch.text,
    );
  }
  if (pending.length) {
    parts.push(supportsImages ? '还需调用 preview_canvas，每行一次。' : '本轮无图，只做结构审阅。');
    parts.push(...pending.map((request) => clean(JSON.stringify(request))));
  }
  return { text: parts.join('\n'), images: batch?.images ?? [] };
}
