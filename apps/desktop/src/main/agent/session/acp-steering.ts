import type { ClientConnection } from '@agentclientprotocol/sdk';
import { z } from 'zod';
import type { SessionLog } from '../../domains/work/index.js';
import type { StreamChunkCoalescer } from './chunk-coalescer.js';
import type { PendingSteer } from './prompt-queue.js';

/** 能力来自本连接的握手，信号同时绑定回合和连接，避免旧确认跨对话生效。 */
export interface NativeSteering {
  connection: ClientConnection;
  sessionId: string;
  signal: AbortSignal;
}

const accepted = z.object({ outcome: z.enum(['injected', 'startedNewTurn']) });

/** 一条本地导演消息可能还含思考和工具，迟到的增量必须定位到原来的正文项。 */
type ChunkTarget = { messageId: string; index: number };
type ChunkKind = 'text' | 'thought';

async function inject({ connection, sessionId, signal }: NativeSteering, text: string) {
  try {
    const result = await connection.agent.request(
      '_session/steering',
      {
        sessionId,
        prompt: [{ type: 'text', text }],
        _meta: { steering: { idleBehavior: 'promptRequired' } },
      },
      { cancellationSignal: signal, stopWaitingOnCancel: true },
    );
    return accepted.safeParse(result).data?.outcome;
  } catch {
    // RPC 错误可能含输入原文或凭据，和明确拒收一样留在原队列。
    return undefined;
  }
}

/** 作为独立 MCP 文本块追加，不修改原工具返回的 JSON、图片和错误标记。 */
export function formatSteers(texts: readonly string[]) {
  return [
    '【用户补充】',
    ...texts,
    '请按这条补充调整接下来的做法和最后的回复；已经做完、且和补充不冲突的部分不用重做。',
  ].join('\n');
}

/** 每轮独占一份。原生和工具回执通道互斥，不能因原生拒收再让工具取走同一条。 */
export class AcpSteering {
  private notice: string | undefined;
  private offeredNotice = false;
  private readonly pending: PendingSteer[] = [];
  private offered: { id: string; count: number } | undefined;
  private inFlight: Promise<void> | undefined;
  private stopped = false;
  private readonly unobserved: PendingSteer[] = [];
  private readonly targets = new Map<string, ChunkTarget>();
  private segment:
    { kind: ChunkKind; key: string | undefined; target: ChunkTarget | undefined } | undefined;

  constructor(
    private readonly log: SessionLog,
    private readonly native?: NativeSteering,
    private readonly chunks?: StreamChunkCoalescer,
  ) {}

  /** 权限说明独立于用户插话，不计入用户排队项，也不带到下一轮。 */
  reportDenial(text: string) {
    if (this.notice !== text) this.log.add('system', { kind: 'text', text });
    this.notice = text;
    this.offeredNotice = false;
  }

  /** 并行工具可在取消回执之前返回，不能让它取走中断恢复所需的说明。 */
  offerNotice() {
    if (this.offeredNotice) return;
    this.offeredNotice = true;
    return this.notice;
  }

  recoveryNotice() {
    this.offeredNotice = true;
    return this.notice;
  }

  add(text: string, originalId?: string) {
    const steerMessageId = this.log.recordSteer(text, originalId);
    this.pending.push({ text, steerMessageId });
    this.log.setQueuedSteerCount(this.pending.length);
    this.sendNext();
  }

  /** 只取队首。拒收后整段后缀留给普通队列，防止后发要求越过前一条。 */
  private sendNext() {
    const item = this.pending[0];
    const native = this.native;
    if (!native || this.inFlight || this.stopped || native.signal.aborted || !item) return;
    this.inFlight = inject(native, item.text).then((outcome) => {
      // 先前已到达的新 ID 可能仍在合并窗口中，刷清时必须保留它先于确认到达的事实。
      if (!native.signal.aborted) this.chunks?.flush();
      this.inFlight = undefined;
      if (native.signal.aborted) return;
      // 已另起一轮的异常回包不能重发，也不能把后续插话送进那一轮。
      if (outcome !== 'injected') this.stopped = true;
      if (!outcome) return;
      this.pending.shift();
      if (outcome === 'injected') this.unobserved.push(item);
      this.log.setQueuedSteerCount(this.pending.length);
      this.sendNext();
    });
  }

  /** v1 不回显插话落地事件。只认新消息、思考与正文切换、工具开始，不以旧工具回包推断进展。 */
  observe(kind: ChunkKind | 'tool', id?: string | null) {
    if (!this.native) return;
    if (kind === 'tool') {
      this.unobserved.length = 0;
      this.segment = undefined;
      return;
    }
    const key = id ? kind + ':' + id : undefined;
    if (this.segment?.kind === kind && (!key || key === this.segment.key)) return;
    // Codex 原生插话可能直接放弃未写完的旧消息，用新 ID 从头回复。
    // 保留实际显示过的半句，不猜标点、不补写。切段前先把缓冲写回原 ID。
    this.chunks?.flush();
    const target = key ? this.targets.get(key) : undefined;
    this.segment = { kind, key, target };
    if (!target) this.unobserved.length = 0;
  }

  /** 计数减少会让 SessionLog 开新段。原 ID 的增量即使晚于工具或新段，仍合并到原项后再次脱敏。 */
  private append(
    target: ChunkTarget,
    kind: ChunkKind,
    text: string,
    redact?: (text: string) => string,
  ) {
    const message = this.log.state.messages.findLast((m) => m.id === target.messageId);
    const item = message?.items[target.index];
    if (message?.status !== 'running' || item?.kind !== kind) return false;
    const joined = item.text + text;
    const items = message.items.with(target.index, { ...item, text: redact?.(joined) ?? joined });
    this.log.replace({ ...message, items });
    return true;
  }

  writeNativeChunk(kind: ChunkKind, text: string, redact?: (text: string) => string) {
    const segment = this.segment;
    if (segment?.kind !== kind) return false;
    const { target, key } = segment;
    if (target) return this.append(target, kind, text, redact);
    // 新消息可能先于 RPC 确认到达，此时计数尚未减少，不能被自动拼回插话上方。
    if (this.inFlight && key) this.log.add('agent', { kind, text: redact?.(text) ?? text });
    else this.log.chunk(kind, text, redact);
    const message = this.log.state.messages.findLast((m) => m.role === 'agent');
    if (message) {
      segment.target = { messageId: message.id, index: message.items.length - 1 };
      if (key) this.targets.set(key, segment.target);
    }
    return true;
  }

  endStream() {
    this.stopped = true;
    return this.inFlight;
  }

  offer(id: string) {
    if (this.native || this.offered || !this.pending.length) return;
    this.offered = { id, count: this.pending.length };
    return formatSteers(this.pending.map((item) => item.text));
  }

  settle(id: string, delivered: boolean) {
    if (this.offered?.id !== id) return;
    const { count } = this.offered;
    this.offered = undefined;
    if (!delivered) return;
    // 回执在途时可能又收到了补充，仅消费当时附上的前缀。
    this.pending.splice(0, count);
    this.log.setQueuedSteerCount(this.pending.length);
  }

  disconnect() {
    this.offered = undefined;
  }

  finish(completed = true) {
    this.disconnect();
    if (this.pending.length) this.log.setQueuedSteerCount(0);
    // injected 只说明 turn/steer 接收。中断前没见新输出时，保留原消息供用户决定是否重发。
    if (!completed) this.pending.unshift(...this.unobserved);
    return this.pending.splice(0);
  }
}
