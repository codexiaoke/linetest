import type { DatabaseSync } from 'node:sqlite';
import { AssistantTaskSchema, type AssistantTask } from '@linetest/contracts';

/** 协作稿单独落盘，不切断主导演正在流式写入的消息，也不进入它的模型上下文。 */
export class AssistantHistory {
  private cached?: { conversationId: string; tasks: AssistantTask[] };
  constructor(private readonly db: DatabaseSync) {}
  initialize() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS assistant_tasks (
        id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, label TEXT NOT NULL,
        task TEXT NOT NULL, anchor TEXT, status TEXT NOT NULL, result TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS assistant_by_conversation ON assistant_tasks(conversation_id);
      UPDATE assistant_tasks SET status='interrupted' WHERE status='running';
    `);
    // 老索引的任务没有可信目标，沿用原记录展示。每列单独检查以兼容升级中断。
    const columns = this.db.prepare('PRAGMA table_info(assistant_tasks)').all();
    for (const field of [
      'threadId TEXT',
      'target TEXT',
      'startedAt INTEGER',
      'finishedAt INTEGER',
    ]) {
      if (!columns.some((column) => column.name === field.split(' ')[0]))
        this.db.exec('ALTER TABLE assistant_tasks ADD COLUMN ' + field);
    }
    delete this.cached;
  }
  list(conversationId: string) {
    if (this.cached?.conversationId === conversationId) return this.cached.tasks;
    const rows = this.db
      .prepare(
        'SELECT id,label,task,anchor,status,result,threadId,target,startedAt,finishedAt FROM assistant_tasks WHERE conversation_id=? ORDER BY rowid',
      )
      .all(conversationId);
    const tasks = rows.map(({ threadId, target, startedAt, finishedAt, ...row }) =>
      AssistantTaskSchema.parse({
        ...row,
        threadId: threadId ?? undefined,
        target: target ?? undefined,
        startedAt: startedAt ?? undefined,
        finishedAt: finishedAt ?? undefined,
      }),
    );
    this.cached = { conversationId, tasks };
    return tasks;
  }
  add(conversationId: string, task: AssistantTask) {
    const {
      id,
      label,
      task: prompt,
      anchor,
      threadId,
      target,
      startedAt,
    } = AssistantTaskSchema.parse(task);
    this.db
      .prepare(
        "INSERT INTO assistant_tasks(id,conversation_id,label,task,anchor,status,result,threadId,target,startedAt) VALUES(?,?,?,?,?,'running','',?,?,?)",
      )
      .run(
        id,
        conversationId,
        label,
        prompt,
        anchor,
        threadId ?? null,
        target ?? null,
        startedAt ?? null,
      );
    delete this.cached;
  }
  /** 已删除的对话或已停止的请求不能被异步回包重新创建。 */
  finish(id: string, status: Exclude<AssistantTask['status'], 'running'>, result: string) {
    this.db
      .prepare(
        "UPDATE assistant_tasks SET status=?,result=?,finishedAt=? WHERE id=? AND status='running'",
      )
      .run(status, result, Date.now(), id);
    delete this.cached;
  }
  clear(conversationId?: string) {
    if (conversationId)
      this.db.prepare('DELETE FROM assistant_tasks WHERE conversation_id=?').run(conversationId);
    else this.db.exec('DELETE FROM assistant_tasks');
    delete this.cached;
  }
}
