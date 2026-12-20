import { expect, it } from 'vitest';
import { AcpSessionSchema, DesktopRequestSchema, WorkbenchSnapshotSchema } from '../src/index.js';
import { emptySnapshot } from './fixtures.js';

it('普通发送与排队接受相同完整载荷，主进程操作只接受指定消息 ID', () => {
  const fields = {
    text: '下一轮',
    selection: { frameIndex: 0, aspectRatio: '16:9' },
    voiceNote: { workId: 'work', conversationId: 'a', frameIndex: 0 },
    references: [{ kind: 'clip', clipId: 'clip' }],
    skills: ['explainer'],
    attachments: [{ kind: 'document', name: '附件', text: '原文' }],
  };
  for (const type of ['send_prompt', 'queue_prompt']) {
    expect(DesktopRequestSchema.parse({ type, ...fields })).toEqual({ type, ...fields });
    expect(DesktopRequestSchema.safeParse({ type, ...fields, id: '伪造' }).success).toBe(false);
  }
  for (const type of ['send_queued_prompt', 'steer_queued_prompt', 'remove_queued_prompt']) {
    expect(DesktopRequestSchema.parse({ type, id: 'id' })).toEqual({ type, id: 'id' });
    expect(DesktopRequestSchema.safeParse({ type, id: '' }).success).toBe(false);
    expect(DesktopRequestSchema.safeParse({ type, id: 'id', text: '修改' }).success).toBe(false);
  }
});

it('旧快照缺省为空且未暂停，新摘要不容许夹带附件正文', () => {
  expect(WorkbenchSnapshotSchema.parse(emptySnapshot).session).toMatchObject({
    queuedPrompts: [],
    queuePaused: false,
  });
  const summary = {
    id: '1',
    text: '消息',
    hasAttachments: true,
    skillCount: 1,
    textOnly: false,
    createdAt: '2026-12-20T00:00:00.000Z',
  };
  const session = { ...emptySnapshot.session, queuedPrompts: [summary], queuePaused: true };
  expect(AcpSessionSchema.parse(session)).toMatchObject(session);
  expect(
    AcpSessionSchema.safeParse({ ...session, queuedPrompts: [{ ...summary, attachments: [] }] })
      .success,
  ).toBe(false);
});
