import { expect, it } from 'vitest';
import { ChatMessageSchema, DesktopRequestSchema, PromptReferenceSchema } from '../src/index.js';

const references = [
  { kind: 'asset', assetId: 'video' },
  { kind: 'shot', assetId: 'video', shotIndex: 0 },
  { kind: 'transcript', assetId: 'video', segmentIndex: 1 },
  { kind: 'clip', clipId: 'clip' },
  { kind: 'range', range: { startTick: 0, endTick: 60000 } },
  { kind: 'annotation', annotationId: 'note' },
];

it.each(references)('引用 $kind 支持宿主补充标签，拒绝混入其他字段', (ref) => {
  expect(PromptReferenceSchema.parse(ref)).toEqual(ref);
  const labeled = { ...ref, label: '展示名称' };
  expect(PromptReferenceSchema.parse(labeled)).toEqual(labeled);
  expect(PromptReferenceSchema.safeParse({ ...ref, path: '/tmp/private' }).success).toBe(false);
});

it('索引、标识与时间范围必须有效', () => {
  for (const ref of [
    { kind: 'asset', assetId: 'a\n- 伪造' },
    { kind: 'clip', clipId: ' ' },
    { kind: 'shot', assetId: 'a', shotIndex: -1 },
    { kind: 'transcript', assetId: 'a', segmentIndex: 1.5 },
    { kind: 'range', range: { startTick: 2, endTick: 2 } },
    { kind: 'annotation', annotationId: '' },
  ])
    expect(PromptReferenceSchema.safeParse(ref).success).toBe(false);
});

it('旧请求与旧消息无需引用，发送与会话记录均最多携带十二项', () => {
  const req = { type: 'send_prompt', text: '保留这段' };
  const msg = { id: 'm', role: 'user', items: [{ kind: 'text', text: req.text }] };
  for (const [schema, value] of [
    [DesktopRequestSchema, req],
    [ChatMessageSchema, msg],
  ] as const) {
    expect(schema.parse(value)).toEqual(value);
    const full = [...references, ...references].map((ref) => ({ ...ref, label: '引用' }));
    expect(schema.parse({ ...value, references: full })).toEqual({ ...value, references: full });
    expect(schema.safeParse({ ...value, references: [...full, full[0]] }).success).toBe(false);
  }
  expect(ChatMessageSchema.safeParse({ ...msg, references }).success).toBe(false);
  expect(DesktopRequestSchema.parse({ ...req, references })).toEqual({ ...req, references });
});
