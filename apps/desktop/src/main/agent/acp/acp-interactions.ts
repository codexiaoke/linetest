import { randomUUID } from 'node:crypto';
import {
  CreateElicitationRequest,
  ElicitationPropertySchema,
  MultiSelectItems,
  type CreateElicitationResponse,
} from '@agentclientprotocol/sdk';
import {
  ClarificationCardSchema,
  type ClarificationCard,
  type ChatMessage,
} from '@linetest/contracts';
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
  private readonly forms = new Map<string, (answers: Answers | null) => void>();
  constructor(private readonly log: SessionLog) {}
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
  private settle(card: ClarificationCard, cancelled: boolean, finish: () => void) {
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
  respondClarification(id: string, answers: Answers | null) {
    const respond = this.forms.get(id);
    if (!respond) throw new Error('澄清请求已失效');
    respond(answers);
  }
  close() {
    for (const respond of this.forms.values()) respond(null);
  }
}
