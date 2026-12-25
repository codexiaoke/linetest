import { agentCacheKey, BUILTIN_DIRECTOR, type WorkbenchSnapshot } from '@linetest/contracts';

// 在草稿中位置与模型 ID 一起保存，两个账号同名也不会发错。正文始终保留可读的 @名称。
export interface InlineModel {
  id: string;
  label: string;
  at: number;
}

export interface TaskTarget {
  id: string;
  label: string;
  names: string[];
}

/** 只列出主进程已解析的可用模型。内置账号可能同厂商同名，实际执行用完整的账号与模型 ID。 */
export function taskTargets(
  snapshot: Pick<
    WorkbenchSnapshot,
    'agentConfigs' | 'detectedAgents' | 'builtinDirector' | 'builtinProviders'
  >,
) {
  const config = snapshot.agentConfigs[agentCacheKey(BUILTIN_DIRECTOR)]?.find(
    (c) => c.id === 'model',
  );
  const targets: TaskTarget[] = [];
  if (snapshot.detectedAgents.some((a) => a.id === 'codex')) {
    targets.push({ id: 'codex', label: 'Codex', names: ['Codex'] });
  }
  for (const item of config?.options ?? []) {
    const account = snapshot.builtinProviders.find((a) => item.id.startsWith(a.id + '/'));
    const names = [item.label, ...item.label.split(' / ')];
    if (account) names.push(account.provider, item.id.slice(account.id.length + 1));
    else if (snapshot.builtinDirector) names.push(snapshot.builtinDirector.provider);
    targets.push({ id: 'builtin:' + item.id, label: item.label, names });
  }
  return targets;
}

const normal = (text: string) => text.trim().toLowerCase();
export function resolveTask(name: string, targets: readonly TaskTarget[]) {
  return targets.filter((t) => t.names.some((value) => normal(value) === normal(name)));
}

// 只在输入框明确发送时识别。引文、讨论和普通提及都留在主对话，不能从模型输出触发。
function typedTask(text: string, targets: readonly TaskTarget[]) {
  const match = /^(?:请)?(让|叫|请|@)\s*(.+)$/su.exec(text.trim());
  if (!match) return;
  const rest = (match[2] ?? '').replace(/^@/u, '');
  const names = new Set(['DeepSeek', 'Codex', ...targets.flatMap((t) => t.names)]);
  const lower = normal(rest);
  for (const name of [...names].filter(Boolean).sort((a, b) => b.length - a.length)) {
    if (!lower.startsWith(normal(name))) continue;
    const tail = rest.slice(name.length);
    const task = tail.replace(/^[\s:：,，]+/u, '').trim();
    if (!task && match[1] !== '@') continue;
    if (match[1] === '@') {
      if (task && !/^[\s:：,，]/u.test(tail)) continue;
    } else if (
      !/^(?:来|帮我|负责|先|单独|去|再|一起)?(?:写|改|编|检查|审|核对|生成|设计|做|给|画|分析|翻译|规划|整理|优化|实现|总结|润色|拟|起草|列|制作|阅读|评估|重构|输出|完成|提供|补充|构思|策划|研究|开发|修复|续写|起名|分解|拆解|创作|撰写|重写|看|找|为我|把|根据|按照|用|基于|将|按要求|扩写|改写|打磨)/u.test(
        task,
      ) ||
      /[?？]|的时候|这句话|什么意思|打个?比方|举个?例|只是举例|还是让|(?:吗|么|呢|好不好|行不行|怎么样|合适不合适|可不可以|可以不)[。！!]?$/u.test(
        task,
      )
    )
      continue;
    const choices = resolveTask(name, targets);
    return { name, task, choices, target: choices.length === 1 ? choices[0] : undefined };
  }
}

/** 只在用户明确指定导演负责另一句时拆分，普通逗号、引号中的台词均保留给协作者。 */
function divideTask(text: string) {
  const match = /[，,；;。！!\n]\s*(?:你|导演|主导演)(继续|来|负责|先|同时|帮我)([^\n]*)$/u.exec(
    text,
  );
  if (
    !match ||
    !match.index ||
    !match[2]?.trim() ||
    /[“「『"‘]/u.test(
      text.slice(0, match.index).replace(/“[^”]*”|「[^」]*」|『[^』]*』|"[^"]*"|‘[^’]*’/gu, ''),
    )
  )
    return { task: text };
  return { task: text.slice(0, match.index).trim(), directorTask: (match[1] ?? '') + match[2] };
}

export function namedTask(text: string, targets: readonly TaskTarget[], model?: InlineModel) {
  if (model && text.startsWith('@' + model.label, model.at)) {
    const before = text.slice(0, model.at).replace(/(?:请)?(?:让|叫|请)\s*$/u, '');
    const after = text.slice(model.at + 1 + model.label.length).replace(/^[\s，,:：]+/u, '');
    const target = targets.find((t) => t.id === model.id);
    return {
      name: model.label,
      choices: target ? [target] : [],
      target,
      ...divideTask((before + after).trim()),
    };
  }
  const typed = typedTask(text, targets);
  return typed && { ...typed, ...divideTask(typed.task) };
}

/** @ 与素材共用菜单。空搜索先给几个常用选项，输入型号或账号后再收窄。 */
export function matchingModels(targets: readonly TaskTarget[], query: string) {
  const words = normal(query)
    .split(/[\s:/]+/u)
    .filter(Boolean);
  return targets
    .filter((target) =>
      words.every((word) => target.names.some((name) => normal(name).includes(word))),
    )
    .sort(
      (a, b) =>
        Number(b.names.some((n) => normal(n).startsWith(normal(query)))) -
        Number(a.names.some((n) => normal(n).startsWith(normal(query)))),
    )
    .slice(0, words.length ? 8 : 3);
}
