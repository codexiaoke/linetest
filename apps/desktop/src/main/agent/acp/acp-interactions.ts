import { randomUUID } from 'node:crypto';
import {
  CreateElicitationRequest,
  ElicitationPropertySchema,
  MultiSelectItems,
  type CreateElicitationResponse,
  type RequestPermissionRequest,
  type RequestPermissionResponse,
} from '@agentclientprotocol/sdk';
import {
  ClarificationCardSchema,
  type ClarificationCard,
  type ChatMessage,
  type PermissionCard,
} from '@linetest/contracts';
import { permissionDetails, permissionText } from './permission-details.js';
import type { SessionLog } from '../../domains/work/index.js';

type Answers = Record<string, string | string[]>;
function fieldOptions(
  list: readonly string[] | null | undefined,
  titled: readonly { const: string; title: string }[] | null | undefined,
) {
  return (
    titled?.map((o) => ({ id: o.const, label: o.title })) ?? list?.map((id) => ({ id, label: id }))
  );
}
function formCard(request: CreateElicitationRequest): ClarificationCard {
  if (!CreateElicitationRequest.isForm(request)) throw new Error('仅支持表单澄清');
  const schema = request.requestedSchema;
  const fields = Object.entries(schema.properties ?? {}).map(([id, field]) => {
    const base = {
      id,
      label: typeof field.title === 'string' ? field.title : id,
      required: schema.required?.includes(id) ?? false,
    };
    if (ElicitationPropertySchema.isString(field)) {
      const options = fieldOptions(field.enum, field.oneOf);
      return options ? { ...base, kind: 'single_choice', options } : { ...base, kind: 'text' };
    }
    if (ElicitationPropertySchema.isArray(field)) {
      const items = field.items;
      const options = fieldOptions(
        MultiSelectItems.isString(items) ? items.enum : undefined,
        MultiSelectItems.isTitled(items) ? items.anyOf : undefined,
      );
      if (options) return { ...base, kind: 'multiple_choice', options };
    }
    throw new Error('澄清字段类型尚未接通');
  });
  return ClarificationCardSchema.parse({
    kind: 'clarification',
    requestId: randomUUID(),
    prompt: request.message,
    fields,
    status: 'pending',
  });
}
function isValidFieldAnswer(
  field: ClarificationCard['fields'][number],
  value: string | string[],
): boolean {
  if (field.kind === 'text') return typeof value === 'string';
  if (field.kind === 'single_choice') return field.options.some((o) => o.id === value);
  return Array.isArray(value) && value.every((v) => field.options.some((o) => o.id === v));
}

function checkAnswers(card: ClarificationCard, answers: Answers) {
  if (Object.keys(answers).some((k) => !card.fields.some((f) => f.id === k)))
    throw new Error('未知澄清字段');
  for (const field of card.fields) {
    const value = Object.hasOwn(answers, field.id) ? answers[field.id] : undefined;
    if (value === undefined && !field.required) continue;
    if (value === undefined || (field.required && value.length === 0))
      throw new Error('缺少必填回答');
    if (!isValidFieldAnswer(field, value)) throw new Error('回答与表单不匹配');
  }
}
/** 仅内存中挂起本次连接的 RPC；用户回答或会话终止时同步保存卡状态并结算对应请求。 */
export class AcpInteractions {
  private readonly permissions = new Map<string, (option: string | null) => void>();
  private readonly forms = new Map<string, (answers: Answers | null) => void>();
  constructor(
    private readonly log: SessionLog,
    private readonly redact: (value: string) => string = (value) => value,
  ) {}
  // 仅回看本轮的工具报告，避免复用历史调用 ID 时错标权限。推断结果不参与权限决策。
  private reportedKind(toolCallId: string) {
    const messages = this.log.state.messages;
    for (let i = messages.length - 1; i >= 0; i--) {
      const message = messages[i];
      if (!message || message.role === 'user') break;
      for (const item of message.items) {
        if (item.kind === 'tool_call' && item.toolCallId === toolCallId) return item.toolKind;
      }
    }
  }
  permission(
    request: RequestPermissionRequest,
    signal: AbortSignal,
  ): Promise<RequestPermissionResponse> {
    const call = request.toolCall;
    const { details, description } = permissionDetails(call, this.redact);
    const toolKind =
      call.kind ?? (details.command ? 'execute' : this.reportedKind(call.toolCallId));
    const card: PermissionCard = {
      kind: 'permission',
      toolCallId: call.toolCallId,
      ...(toolKind ? { toolKind } : {}),
      requestId: randomUUID(),
      description,
      details,
      options: request.options.map((o) => ({
        id: o.optionId,
        label: permissionText(o.name, this.redact, 160) || '其他选项',
      })),
      response: { status: 'pending' },
    };
    return new Promise((resolve, reject) => {
      const cancel = () => this.permissions.get(card.requestId)?.(null);
      this.permissions.set(card.requestId, (option) => {
        if (option !== null && !card.options.some((o) => o.id === option))
          throw new Error('无效权限选项');
        const response =
          option === null
            ? { status: 'cancelled' as const }
            : { status: 'answered' as const, optionId: option };
        this.settle({ ...card, response }, option === null, () => {
          this.permissions.delete(card.requestId);
          signal.removeEventListener('abort', cancel);
          resolve({
            outcome:
              option === null
                ? { outcome: 'cancelled' }
                : { outcome: 'selected', optionId: option },
          });
        });
      });
      try {
        this.log.add('agent', card);
      } catch (e) {
        this.permissions.delete(card.requestId);
        reject(e);
        return;
      }
      signal.addEventListener('abort', cancel, { once: true });
      if (signal.aborted) cancel();
    });
  }
  clarify(req: CreateElicitationRequest, signal: AbortSignal): Promise<CreateElicitationResponse> {
    const card = formCard(req);
    return new Promise((resolve, reject) => {
      const cancel = () => this.forms.get(card.requestId)?.(null);
      this.forms.set(card.requestId, (answers) => {
        if (answers) checkAnswers(card, answers);
        const selectedLabels =
          answers &&
          card.fields.flatMap((field) => {
            if (field.kind === 'text' || !Object.hasOwn(answers, field.id)) return [];
            const value = answers[field.id];
            return field.options
              .filter((o) => (Array.isArray(value) ? value.includes(o.id) : value === o.id))
              .map((o) => o.label);
          });
        this.settle(
          {
            ...card,
            status: answers ? 'answered' : 'cancelled',
            ...(selectedLabels?.length && { selectedLabels }),
          },
          answers === null,
          () => {
            this.forms.delete(card.requestId);
            signal.removeEventListener('abort', cancel);
            resolve(answers ? { action: 'accept', content: answers } : { action: 'cancel' });
          },
        );
      });
      try {
        this.log.add('agent', card);
      } catch (e) {
        this.forms.delete(card.requestId);
        reject(e);
        return;
      }
      signal.addEventListener('abort', cancel, { once: true });
      if (signal.aborted) cancel();
    });
  }
  /** 用户回答持久化后才交给智能体；取消即使落盘失败也必须释放监听并结算 RPC。 */
  private settle(card: PermissionCard | ClarificationCard, cancelled: boolean, finish: () => void) {
    const matches = (item: ChatMessage['items'][number]) =>
      item.kind === card.kind && item.requestId === card.requestId;
    try {
      const message = this.log.state.messages.find((m) => m.items.some(matches));
      if (!message) throw new Error('待答卡不存在');
      this.log.replace({
        ...message,
        items: message.items.map((item) => (matches(item) ? card : item)),
      });
    } catch (error) {
      if (!cancelled) throw error;
      console.error('取消请求时保存卡状态失败', error);
    } finally {
      if (cancelled) finish();
    }
    if (!cancelled) finish();
  }
  get awaitingClarification() {
    return this.forms.size > 0;
  }
  respondPermission(id: string, option: string | null) {
    const respond = this.permissions.get(id);
    if (!respond) throw new Error('权限请求已失效');
    respond(option);
  }
  respondClarification(id: string, answers: Answers | null) {
    const respond = this.forms.get(id);
    if (!respond) throw new Error('澄清请求已失效');
    respond(answers);
  }
  close() {
    for (const respond of this.permissions.values()) respond(null);
    for (const respond of this.forms.values()) respond(null);
  }
}
