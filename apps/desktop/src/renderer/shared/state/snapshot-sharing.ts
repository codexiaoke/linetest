import type { WorkbenchSnapshot } from '@linetest/contracts';

type View = WorkbenchSnapshot['view'];
type Messages = WorkbenchSnapshot['session']['messages'];

// 只比较契约校验后的无环数据树。对象键序无关，数组顺序、缺失键与显式空值有区别。
function equalValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!equalValue(a[i], b[i])) return false;
    }
    return true;
  }
  if (Array.isArray(b)) return false;
  return equalFields(a as Record<string, unknown>, b as Record<string, unknown>);
}

function equalFields(a: Record<string, unknown>, b: Record<string, unknown>) {
  let count = 0;
  for (const key in a) {
    if (!Object.hasOwn(a, key)) continue;
    if (!Object.hasOwn(b, key) || !equalValue(a[key], b[key])) return false;
    count++;
  }
  for (const key in b) {
    if (Object.hasOwn(b, key)) count--;
  }
  return count === 0;
}

/** 时间戳和数量只用于快速排除，不能替代对候选、主题、素材和解析后时间轴的完整比较。 */
export function isEqualWorkView(a: View, b: View): boolean {
  if (a === b) return true;
  if (a.status !== b.status) return false;
  if (a.status === 'empty' || b.status === 'empty') return true;
  if (a.workDirectory !== b.workDirectory) return false;
  if (
    a.status === 'preview' &&
    b.status === 'preview' &&
    (a.cardId !== b.cardId || a.planId !== b.planId || a.baseDurationTicks !== b.baseDurationTicks)
  )
    return false;
  if (
    a.work.metadata.updatedAt !== b.work.metadata.updatedAt ||
    a.work.tracks.length !== b.work.tracks.length ||
    a.timeline.clips.length !== b.timeline.clips.length ||
    a.work.assets.length !== b.work.assets.length
  )
    return false;
  return equalValue(a, b);
}

function reuse<T>(previous: T, next: T): T {
  return equalValue(previous, next) ? previous : next;
}

function shareMessages(previous: Messages, next: Messages): Messages {
  if (previous === next) return previous;
  const messages = next.map((message, i) => {
    const old = previous[i];
    if (!old || old.id !== message.id) return message;
    if (equalValue(old, message)) return old;
    // 流式正文与已完成的工具可能在同一条消息内，保留工具和修改卡的引用。
    const items = message.items.map((item, j) => {
      const before = old.items[j];
      return before ? reuse(before, item) : item;
    });
    return Object.freeze({ ...message, items: Object.freeze(items) });
  });
  return previous.length === messages.length && messages.every((m, i) => m === previous[i])
    ? previous
    : Object.freeze(messages);
}

/** IPC 会复制整棵树。只在相邻快照间共享对话缓存键和工作台面板实际消费的分支。 */
export function shareSnapshot(
  previous: WorkbenchSnapshot,
  next: WorkbenchSnapshot,
): WorkbenchSnapshot {
  const messages = shareMessages(previous.session.messages, next.session.messages);
  return Object.freeze({
    ...next,
    view: isEqualWorkView(previous.view, next.view) ? previous.view : next.view,
    session: Object.freeze({ ...next.session, messages }),
    portraitWarnings: reuse(previous.portraitWarnings, next.portraitWarnings),
    templates: reuse(previous.templates, next.templates),
    creativeGuides: reuse(previous.creativeGuides, next.creativeGuides),
    assetAnalysis: reuse(previous.assetAnalysis, next.assetAnalysis),
    plugins: reuse(previous.plugins, next.plugins),
    speechProfiles: reuse(previous.speechProfiles, next.speechProfiles),
    course: reuse(previous.course, next.course),
    backgroundWorks: reuse(previous.backgroundWorks, next.backgroundWorks),
    jobs: reuse(previous.jobs, next.jobs),
    snapshots: reuse(previous.snapshots, next.snapshots),
    capture: reuse(previous.capture, next.capture),
  });
}
