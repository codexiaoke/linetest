import type { PreferredAgent } from '@linetest/contracts';
import { withIsolatedAgent } from '../acp/agent-catalog-probe.js';
import type { AgentResolutionOptions } from '../acp/agent-process.js';
import type { DirectorWorker } from '../builtin/engine/index.js';
import type { WorkerProviderConfig } from '../builtin/worker-protocol.js';

const instructions =
  '你是 Linetest 中由用户点名的协作智能体。按这次任务直接交付文字、剧本或代码，使用用户的语言。如有历史，只参考本次协作已有的文字和稿件。不要调用工具、读写文件或声称已经修改了作品。';

export interface AssistantInput {
  id: string;
  task: string;
  signal: AbortSignal;
  progress: (text: string) => void;
}

/** 每个任务使用全新的 Worker，只授予这次选中的模型，不带主对话、工具或备用路由。 */
export async function runBuiltinAssistant(
  input: AssistantInput,
  worker: DirectorWorker,
  config: WorkerProviderConfig,
) {
  const { signal, id, task } = input;
  let result = '';
  const cancel = () => {
    void worker.cancelTurn(id).catch(() => {});
    void worker.dispose().catch(() => {});
  };
  signal.addEventListener('abort', cancel, { once: true });
  const off = worker.subscribeTurnEvents((event) => {
    if (event.turnId === id && event.type === 'stream_event' && event.event === 'text') {
      result += event.delta;
      input.progress(result);
    }
  });
  try {
    signal.throwIfAborted();
    await worker.start();
    signal.throwIfAborted();
    const reply = await worker.startTurn({
      turnId: id,
      conversationId: id,
      config,
      systemPrompt: instructions,
      tools: [],
      transcript: [],
      userMessage: { text: task },
    });
    signal.throwIfAborted();
    if (reply.turnId !== id || reply.stopReason !== 'stop') throw new Error('协作任务未正常完成');
    return result;
  } finally {
    off();
    signal.removeEventListener('abort', cancel);
    await worker.dispose();
  }
}

/** 本机 Codex 另开只读会话，无法确认沙箱状态时不发送任务。不给它接入作品工具桥。 */
export async function runCodexAssistant(
  input: AssistantInput,
  target: PreferredAgent,
  resolution: AgentResolutionOptions,
) {
  const { signal, task } = input;
  let active: string | undefined;
  let result = '';
  return withIsolatedAgent(
    {
      target,
      resolution,
      signal,
      timeoutMs: 30000,
      update: ({ sessionId, update }) => {
        if (
          sessionId === active &&
          update.sessionUpdate === 'agent_message_chunk' &&
          update.content.type === 'text'
        ) {
          result += update.content.text;
          input.progress(result);
        }
      },
    },
    async ({ connection, sessionId, options }) => {
      const opts = { cancellationSignal: signal, stopWaitingOnCancel: true };
      const readonly = () => options.some((o) => o.id === 'mode' && o.currentValue === 'read-only');
      if (!readonly()) {
        options = (
          await connection.agent.request(
            'session/set_config_option',
            { sessionId, configId: 'mode', value: 'read-only' },
            opts,
          )
        ).configOptions;
        if (!readonly()) throw new Error('无法确认只读模式');
      }
      signal.throwIfAborted();
      active = sessionId;
      const response = await connection.agent.request(
        'session/prompt',
        { sessionId, prompt: [{ type: 'text', text: instructions + '\n\n' + task }] },
        opts,
      );
      if (response.stopReason !== 'end_turn') throw new Error('协作任务未正常完成');
      return result;
    },
  );
}
