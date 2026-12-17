import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { basicDomain } from '../../../infra/ports.js';
import {
  AgentTranscriptRecordSchema,
  SessionLog,
  WorkRepository,
  type AgentTranscriptRecord,
} from '../index.js';

let repo: WorkRepository;
let log: SessionLog;
let a: string;
let b: string;
const record = (conversationId: string): AgentTranscriptRecord => ({
  conversationId,
  piAiVersion: '1.9.0',
  updatedAt: '2026-12-15T00:00:00.000Z',
  entries: [
    {
      role: 'user',
      content: [
        { type: 'text', text: '看图' },
        { type: 'image', assetId: 'cover', mimeType: 'image/png', bytes: 123 },
      ],
    },
    { role: 'assistant', content: '已收到', usage: { input: 3 } },
  ],
});

beforeEach(() => {
  const directory = mkdtempSync(join(tmpdir(), 'lt-transcript-'));
  repo = WorkRepository.create(directory, basicDomain.create('上下文', '16:9'));
  log = new SessionLog(repo.index, () => {});
  a = log.createConversation();
  b = log.createConversation();
});

afterEach(() => {
  repo.close();
  rmSync(repo.directory, { recursive: true, force: true });
});

it('旧库补表后保留原对话，按对话替换版本与条目，重开时可恢复', () => {
  const { directory } = repo;
  log.add('user', { kind: 'text', text: '之前的对话' });
  repo.close();
  const legacy = new DatabaseSync(join(directory, '.linetest/index.sqlite'));
  try {
    legacy.exec('DROP TABLE agent_transcript');
  } finally {
    legacy.close();
  }
  repo = WorkRepository.open(directory);
  expect(repo.index.getAgentTranscript(a)).toBeUndefined();
  repo.index.saveAgentTranscript(record(a));
  repo.index.saveAgentTranscript(record(b));
  const next = {
    ...record(a),
    piAiVersion: '1.9.1',
    updatedAt: '2026-12-15T00:00:01Z',
    entries: [{ role: 'user', content: '新回合' }],
  };
  repo.index.saveAgentTranscript(next);
  repo.close();
  repo = WorkRepository.open(directory);
  expect(repo.index.getAgentTranscript(a)).toEqual(next);
  expect(repo.index.getAgentTranscript(b)).toEqual(record(b));
  expect(repo.index.messages(b)[0]?.items[0]).toMatchObject({ text: '之前的对话' });
  expect(repo.index.messages(a)).toEqual([]);
  repo.index.deleteAgentTranscript(b);
  expect(repo.index.getAgentTranscript(b)).toBeUndefined();
  expect(repo.index.messages(b)).toHaveLength(1);
});

it('清空或删除只移除所属记录，全量清空不遗留上下文', () => {
  const db = repo.index;
  db.saveAgentTranscript(record(a));
  db.saveAgentTranscript(record(b));
  log.clearMessages();
  expect(db.getAgentTranscript(b)).toBeUndefined();
  expect(db.getAgentTranscript(a)).toEqual(record(a));
  db.saveAgentTranscript(record(b));
  log.deleteConversation(a);
  expect(db.getAgentTranscript(a)).toBeUndefined();
  expect(db.getAgentTranscript(b)).toEqual(record(b));
  db.clearMessages();
  expect(db.getAgentTranscript(b)).toBeUndefined();
});

it('递归拒绝工具结果里的裸图片、数据地址和不可序列化数据，不覆盖上一次记录', () => {
  const db = repo.index;
  db.saveAgentTranscript(record(a));
  for (const image of [
    { type: 'image', data: 'AQID', mimeType: 'image/png' },
    { type: 'image', source: { type: 'base64', data: 'AQID' } },
    { type: 'image', base64: 'AQID' },
    { type: 'image', b64_json: 'AQID' },
    { type: 'image', bytes: [1, 2, 3] },
    { type: 'image', url: 'data:image/jpeg;base64,AQID' },
  ]) {
    const entries = [{ role: 'toolResult', content: [{ details: { results: [[image]] } }] }];
    expect(() => db.saveAgentTranscript({ ...record(a), entries })).toThrow(/图片/);
  }
  for (const patch of [
    { entries: [undefined] },
    { entries: [1n] },
    { conversationId: '' },
    { piAiVersion: ' ' },
    { updatedAt: '' },
    { other: '额外字段' },
  ]) {
    expect(AgentTranscriptRecordSchema.safeParse({ ...record(a), ...patch }).success).toBe(false);
  }
  expect(db.getAgentTranscript(a)).toEqual(record(a));
});

it('上下文删除失败时消息与对话也回滚，不广播半清空的视图', () => {
  const db = repo.index;
  db.saveAgentTranscript(record(b));
  log.add('user', { kind: 'text', text: '保留' });
  const original = db.messages(b);
  const fail = vi.spyOn(db, 'deleteAgentTranscript').mockImplementation(() => {
    throw new Error('模拟删除失败');
  });
  try {
    expect(() => log.clearMessages()).toThrow('模拟删除失败');
    expect(() => log.deleteConversation(b)).toThrow('模拟删除失败');
    expect(db.messages(b)).toEqual(original);
    expect(db.getAgentTranscript(b)).toEqual(record(b));
    expect(db.listConversations().some((c) => c.id === b)).toBe(true);
    expect(log.state.messages).toEqual(original);
  } finally {
    fail.mockRestore();
  }
});

it('作品索引启用 WAL 和 NORMAL，任务读取复用冻结结果，更新不改变插入顺序', () => {
  const index = repo.index;
  const db = index['db'];
  expect(db.prepare('PRAGMA journal_mode').get()?.journal_mode).toBe('wal');
  expect(db.prepare('PRAGMA synchronous').get()?.synchronous).toBe(1);
  const job = { id: 'first', kind: 'export', title: '首个', state: { status: 'queued' } } as const;
  index.saveJob(job);
  index.saveJob({ ...job, id: 'second' });
  const before = index.jobs();
  const prepare = vi.spyOn(db, 'prepare');
  try {
    expect(index.jobs()).toBe(before);
    expect(prepare).not.toHaveBeenCalled();
    const state = { status: 'running' as const, progress: 0.4 };
    index.saveJob({ ...job, state });
    state.progress = 1;
    const after = index.jobs();
    expect(after.map((j) => j.id)).toEqual(['first', 'second']);
    expect(after[0]?.state).toEqual({ status: 'running', progress: 0.4 });
    expect(before[0]?.state.status).toBe('queued');
    expect(after[1]).toBe(before[1]);
    expect(Object.isFrozen(after)).toBe(true);
    expect(Object.isFrozen(after[0])).toBe(true);
    expect(Object.isFrozen(after[0]?.state)).toBe(true);
    expect(prepare.mock.calls.filter(([sql]) => sql.includes('FROM jobs'))).toHaveLength(0);
  } finally {
    prepare.mockRestore();
  }
});

it('任务事务回滚丢弃更新与新增，下一次回读后继续命中缓存', () => {
  const index = repo.index;
  const job = { id: 'first', kind: 'export', title: '测试', state: { status: 'queued' } } as const;
  index.saveJob(job);
  expect(() =>
    index.transaction(() => {
      index.saveJob({ ...job, state: { status: 'cancelled' } });
      index.saveJob({ ...job, id: 'second' });
      expect(index.jobs()).toHaveLength(2);
      throw new Error('回滚');
    }),
  ).toThrow('回滚');
  const after = index.jobs();
  expect(after).toEqual([job]);
  expect(index.jobs()).toBe(after);
  index.saveJob({ ...job, state: { status: 'completed' } });
  repo.close();
  repo = WorkRepository.open(repo.directory);
  expect(repo.index.jobs()[0]?.state.status).toBe('completed');
});
