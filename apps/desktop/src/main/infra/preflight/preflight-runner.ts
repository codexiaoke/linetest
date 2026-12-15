import { addAbortListener } from 'node:events';
import {
  createIdlePreflightState,
  EnvironmentPreflightStateSchema,
  PreflightComputeInfoSchema,
  PreflightPermissionsSchema,
  type EnvironmentPreflightState,
  type PreflightCheckId,
  type PreflightCheckItem,
  type PreflightComputeInfo,
  type PreflightPermissions,
} from '@linetest/contracts';

type Probe<T> = (signal: AbortSignal) => T | Promise<T>;
type VoiceInfo = Pick<EnvironmentPreflightState, 'localModelCount' | 'hasSpeechConfig'>;

/**
 * 宿主只注入本地只读查询。不得连网、启动推理、申请权限或返回配置原文。
 * 权限由媒体探测器读取现状，不支持读取的平台可省略。
 */
export interface PreflightDependencies {
  probeCompute: Probe<PreflightComputeInfo>;
  probeMediaEngine: Probe<{ ready: boolean; permissions?: PreflightPermissions }>;
  probeDirector: Probe<boolean>;
  probeVoice: Probe<VoiceInfo>;
}

/** 轮次由调度方分配。取消后不再发送进度，调用方通过 AbortError 识别取消。 */
export interface PreflightOptions {
  runId: number;
  trigger: EnvironmentPreflightState['trigger'];
  timeoutMs?: number;
  signal?: AbortSignal;
  onUpdate?: (state: EnvironmentPreflightState) => void;
}

interface CheckResult {
  status: 'ready' | 'attention' | 'unavailable';
  summary: string;
  data?: Partial<
    Pick<
      EnvironmentPreflightState,
      'compute' | 'permissions' | 'directorReady' | 'localModelCount' | 'hasSpeechConfig'
    >
  >;
}

/** 逐字段取值并校验，不直接展开探测器返回对象或将异常文本拼入快照。 */
async function inspect(
  id: PreflightCheckId,
  deps: PreflightDependencies,
  signal: AbortSignal,
): Promise<CheckResult> {
  const fields = EnvironmentPreflightStateSchema.shape;
  switch (id) {
    case 'compute': {
      const compute = PreflightComputeInfoSchema.parse(await deps.probeCompute(signal));
      const known = compute.diskFreeBytes !== undefined;
      return {
        status: known ? 'ready' : 'attention',
        summary: known ? '已读取硬件和可用空间' : '未能读取磁盘可用空间',
        data: { compute },
      };
    }
    case 'media_engine': {
      const { ready, permissions } = await deps.probeMediaEngine(signal);
      return {
        status: ready ? 'ready' : 'unavailable',
        summary: ready ? '音视频与构图引擎可用' : '音视频或构图引擎不可用',
        data: permissions ? { permissions: PreflightPermissionsSchema.parse(permissions) } : {},
      };
    }
    case 'director': {
      const directorReady = fields.directorReady.parse(await deps.probeDirector(signal));
      return {
        status: directorReady ? 'ready' : 'attention',
        summary: directorReady ? '已有可用的导演通道' : '请配置 AI 导演通道',
        data: { directorReady },
      };
    }
    case 'voice': {
      const voice = await deps.probeVoice(signal);
      const localModelCount = fields.localModelCount.parse(voice.localModelCount);
      const hasSpeechConfig = fields.hasSpeechConfig.parse(voice.hasSpeechConfig);
      return {
        status: hasSpeechConfig ? 'ready' : 'attention',
        summary: hasSpeechConfig ? '已配置配音服务' : '尚未配置配音服务',
        data: { localModelCount, hasSpeechConfig },
      };
    }
  }
}

function checkCancellation(signal?: AbortSignal) {
  if (signal?.aborted) throw new DOMException('环境体检已取消', 'AbortError');
}

/** 将中止信号和结果竞速，忽略取消信号的探测器也不能阻塞体检或迟到回写。 */
async function runCheck(
  id: PreflightCheckId,
  deps: PreflightDependencies,
  options: PreflightOptions,
): Promise<CheckResult> {
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), options.timeoutMs ?? 1500);
  const signal = options.signal
    ? AbortSignal.any([options.signal, deadline.signal])
    : deadline.signal;
  let listener: ReturnType<typeof addAbortListener> | undefined;
  const interrupted = new Promise<never>((_, reject) => {
    listener = addAbortListener(signal, () => reject());
  });
  try {
    return await Promise.race([inspect(id, deps, signal), interrupted]);
  } catch {
    checkCancellation(options.signal);
    return {
      status: 'attention',
      summary: deadline.signal.aborted ? '检查超时，请稍后重试' : '未能完成检查，请稍后重试',
    };
  } finally {
    // 完成、超时与外部取消共用同一释放路径。
    clearTimeout(timer);
    listener?.[Symbol.dispose]();
  }
}

/** 按契约顺序发送独立进度快照，单项失败不影响后续项目。 */
export async function runEnvironmentPreflight(
  deps: PreflightDependencies,
  options: PreflightOptions,
): Promise<EnvironmentPreflightState> {
  const { signal, onUpdate, runId, trigger } = options;
  checkCancellation(signal);
  let state: EnvironmentPreflightState = {
    ...createIdlePreflightState(),
    runId,
    trigger,
    status: 'running',
    startedAt: new Date().toISOString(),
  };
  function update(item: PreflightCheckItem, data?: CheckResult['data']) {
    state = {
      ...state,
      ...data,
      checks: state.checks.map((check) => (check.id === item.id ? item : check)),
    };
    onUpdate?.(state);
    checkCancellation(signal);
  }
  for (const item of state.checks) {
    update({ ...item, status: 'running' });
    const start = performance.now();
    const { status, summary, data } = await runCheck(item.id, deps, options);
    checkCancellation(signal);
    const elapsedMs = Math.round(performance.now() - start);
    update({ ...item, status, summary, elapsedMs }, data);
  }
  state = { ...state, status: 'completed', completedAt: new Date().toISOString() };
  onUpdate?.(state);
  return state;
}
