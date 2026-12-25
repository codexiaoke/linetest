import type { DatabaseSync } from 'node:sqlite';
import {
  AssistantTaskSchema,
  SubagentActivityItemSchema,
  type AssistantTask,
  type SubagentActivityItem,
} from '@linetest/contracts';
import { z } from 'zod';

const ActivityListSchema = z.array(SubagentActivityItemSchema);

function parseItems(raw: unknown): SubagentActivityItem[] | undefined {
  if (typeof raw !== 'string' || !raw.trim()) return undefined;
  try {
    const parsed = ActivityListSchema.safeParse(JSON.parse(raw));
    return parsed.success && parsed.data.length ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

const EXTRA_COLUMNS = [
  'threadId TEXT',
  'target TEXT',
  'startedAt INTEGER',
  'finishedAt INTEGER',
  'title TEXT',
  'role TEXT',
  'origin TEXT',
  'parentTurnId TEXT',
  'agentId TEXT',
  'items TEXT',
] as const;

const SELECT_SQL =
  'SELECT id,label,task,anchor,status,result,threadId,target,startedAt,finishedAt,title,role,origin,parentTurnId,agentId,items FROM assistant_tasks WHERE conversation_id=? ORDER BY rowid';

/** 子智能体回合记录单独落盘，保留完整工作日志与结果，不与主导演流式消息互相切断。 */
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
    // 兼容旧版索引库：每列单独检查并平滑补齐，升级中断不会破坏已有记录。
    const columns = this.db.prepare('PRAGMA table_info(assistant_tasks)').all();
    for (const field of EXTRA_COLUMNS) {
      if (!columns.some((column) => column.name === field.split(' ')[0]))
        this.db.exec('ALTER TABLE assistant_tasks ADD COLUMN ' + field);
    }
    delete this.cached;
  }
  list(conversationId: string) {
    if (this.cached?.conversationId === conversationId) return this.cached.tasks;
    const rows = this.db.prepare(SELECT_SQL).all(conversationId);
    const tasks = rows.map(
      ({
        threadId,
        target,
        startedAt,
        finishedAt,
        title,
        role,
        origin,
        parentTurnId,
        agentId,
        items,
        ...row
      }) =>
        AssistantTaskSchema.parse({
          ...row,
          threadId: threadId ?? undefined,
          target: target ?? undefined,
          startedAt: startedAt ?? undefined,
          finishedAt: finishedAt ?? undefined,
          title: title ?? undefined,
          role: role ?? undefined,
          origin: origin ?? undefined,
          parentTurnId: parentTurnId ?? undefined,
          agentId: agentId ?? undefined,
          items: parseItems(items),
        }),
    );
    this.cached = { conversationId, tasks };
    return tasks;
  }
  add(conversationId: string, task: AssistantTask) {
    const parsed = AssistantTaskSchema.parse(task);
    this.db
      .prepare(
        "INSERT INTO assistant_tasks(id,conversation_id,label,task,anchor,status,result,threadId,target,startedAt,title,role,origin,parentTurnId,agentId,items) VALUES(?,?,?,?,?,'running','',?,?,?,?,?,?,?,?,?)",
      )
      .run(
        parsed.id,
        conversationId,
        parsed.label,
        parsed.task,
        parsed.anchor,
        parsed.threadId ?? null,
        parsed.target ?? null,
        parsed.startedAt ?? null,
        parsed.title ?? null,
        parsed.role ?? null,
        parsed.origin ?? null,
        parsed.parentTurnId ?? null,
        parsed.agentId ?? null,
        parsed.items?.length ? JSON.stringify(parsed.items) : null,
      );
    delete this.cached;
  }
  /** 已删除的对话或已停止的请求不能被异步回包重新创建。 */
  finish(
    id: string,
    status: Exclude<AssistantTask['status'], 'running'>,
    result: string,
    items?: readonly SubagentActivityItem[],
  ) {
    const serialized = items?.length ? JSON.stringify(ActivityListSchema.parse(items)) : null;
    this.db
      .prepare(
        "UPDATE assistant_tasks SET status=?,result=?,finishedAt=?,items=COALESCE(?,items) WHERE id=? AND status='running'",
      )
      .run(status, result, Date.now(), serialized, id);
    delete this.cached;
  }
  clear(conversationId?: string) {
    if (conversationId)
      this.db.prepare('DELETE FROM assistant_tasks WHERE conversation_id=?').run(conversationId);
    else this.db.exec('DELETE FROM assistant_tasks');
    delete this.cached;
  }
}
