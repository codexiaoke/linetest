import type { DesktopRequest, WorkbenchSnapshot } from '@linetest/contracts';
export type ChatItemViewModel = WorkbenchSnapshot['session']['messages'][number]['items'][number];
export type Question = Extract<ChatItemViewModel, { kind: 'clarification' }>;
export type Permission = Extract<ChatItemViewModel, { kind: 'permission' }>;
export type Card = Extract<ChatItemViewModel, { kind: 'modification' }>['card'];

/** 只回传表单声明的字段；空可选项省略，多选保留数组，取消使用 null。 */
export function clarificationResponse(question: Question, data: FormData | null): DesktopRequest {
  const entries: [string, string | string[]][] = [];
  if (data)
    for (const field of question.fields) {
      const values = data
        .getAll(field.id)
        .map(String)
        .filter((value) => value.trim());
      if (!values.length && field.required) throw new Error('请填写「' + field.label + '」');
      if (values.length)
        entries.push([field.id, field.kind === 'multiple_choice' ? values : (values[0] ?? '')]);
    }
  return {
    type: 'clarification_response',
    requestId: question.requestId,
    answers: data ? Object.fromEntries(entries) : null,
  };
}
export function permissionResponse(item: Permission, optionId: string | null): DesktopRequest {
  return { type: 'permission_response', requestId: item.requestId, optionId };
}
export function tuneCard(
  card: Card,
  paramId: string,
  value: string | number | boolean,
): DesktopRequest {
  return { type: 'tune_card', cardId: card.cardId, paramId, value };
}
