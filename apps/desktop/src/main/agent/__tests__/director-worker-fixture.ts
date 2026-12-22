import { BUILTIN_DIRECTOR } from '@linetest/contracts';
import type { WorkbenchHostController } from '../../workbench/workbench-controller.js';
import { expect, vi } from 'vitest';
import type { DirectorWorker } from '../builtin/engine/index.js';
import { snapshot, userText } from '../builtin/worker-context.js';
import type {
  WorkerTurnEvent,
  WorkerPayload,
  WorkerTurn,
  WorkerToolResult,
  WorkerVision,
} from '../builtin/worker-protocol.js';
import type { WorkerState } from '../builtin/worker-host.js';

export const secret = 'sk-synthetic-1';
export const usage = {
  inputTokens: 10,
  outputTokens: 2,
  cacheReadTokens: 6,
  cacheWriteTokens: 1,
  contextWindow: 32000,
  contextTokens: 19,
  contextUsedRatio: 19 / 32000,
};
type Input = WorkerPayload<WorkerTurn>;
type End = Extract<WorkerTurnEvent, { type: 'turn_ended' }>;
const ack = async () => ({ type: 'ack' as const, id: 1 });

export class TestWorker implements DirectorWorker {
  readonly requests: Input[] = [];
  readonly receipts: WorkerPayload<WorkerToolResult>[] = [];
  readonly images: WorkerPayload<WorkerVision>[] = [];
  readonly listeners = new Set<(event: WorkerTurnEvent) => void>();
  readonly pending = new Map<string, (result: End) => void>();
  constructor(readonly state: (value: WorkerState) => void) {}
  async start() {
    return {
      type: 'pong' as const,
      id: 1,
      piAiVersion: '1.9.0',
      cleanEnv: true,
      netFetchAvailable: true,
      agentCoreAvailable: true,
      providers: [],
    };
  }
  subscribeTurnEvents(listener: (event: WorkerTurnEvent) => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  emit(event: WorkerTurnEvent) {
    for (const listener of this.listeners) listener(event);
  }
  async startTurn(request: Input) {
    this.requests.push(request);
    this.emit({ type: 'turn_started', turnId: request.turnId });
    return new Promise<End>((resolve) => this.pending.set(request.turnId, resolve));
  }
  finish(request: Input, stopReason: End['stopReason'] = 'stop', undeliveredSteers?: string[]) {
    const { turnId } = request;
    const finalTranscript = [
      ...request.transcript,
      ...snapshot([
        userText(request.userMessage.text),
        userText('回复 ' + secret + ' sk-synthetic-2'),
      ]),
    ];
    this.emit({ type: 'transcript_snapshot', turnId, transcript: finalTranscript });
    this.emit({ type: 'usage_update', turnId, usage });
    this.pending.get(turnId)?.({
      type: 'turn_ended',
      turnId,
      id: 1,
      finalTranscript,
      stopReason,
      usage,
      ...(undeliveredSteers?.length ? { undeliveredSteers } : {}),
    });
    this.pending.delete(turnId);
  }
  async cancelTurn(turnId: string) {
    const request = this.requests.find((r) => r.turnId === turnId);
    if (request) this.finish(request, 'aborted');
    return ack();
  }
  steerTurn = vi.fn(ack);
  async sendToolResult(result: WorkerPayload<WorkerToolResult>) {
    this.receipts.push(result);
    return ack();
  }
  async visionAnalyze(request: WorkerPayload<WorkerVision>) {
    this.images.push(request);
    return { type: 'vision_result' as const, id: 2, report: '主体位于右侧 ' + secret };
  }
  async compactTurn() {
    return {
      type: 'compact_result' as const,
      id: 1,
      summary: '摘要',
      transcript: snapshot([userText('摘要')]),
      usage: {
        ...usage,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        contextTokens: 12,
        contextUsedRatio: 12 / 32000,
        compactAtRatio: 0.85,
      },
    };
  }
  async dispose() {
    this.state('disposed');
  }
}

export const provider = {
  id: 'one',
  provider: 'custom',
  name: '工作台',
  baseUrl: 'https://example.invalid/v1',
  apiKey: secret,
  customModels: [{ id: 'text', supportsImages: false, reasoning: false, contextWindow: 32000 }],
};

export async function setup(host: WorkbenchHostController) {
  await host.dispatch({ type: 'set_preferred_agent', preferredAgent: BUILTIN_DIRECTOR });
  await host.dispatch({ type: 'save_builtin_provider', provider });
  await host.dispatch({ type: 'accept_builtin_disclosure' });
  const work = host['current'];
  if (!work) throw new Error('缺少作品');
  return work;
}

export async function pendingTurn(worker: TestWorker, index: number, expected: string) {
  await vi.waitFor(() => expect(worker.requests[index]?.userMessage.text).toContain(expected));
  const request = worker.requests[index];
  if (!request) throw new Error('缺少排队回合');
  return request;
}
