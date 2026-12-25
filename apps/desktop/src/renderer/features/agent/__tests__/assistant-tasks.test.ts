import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AssistantThread } from '../collaboration/AssistantThread';
import { groupThreads, withAssistants, type Turn } from '../collaboration/threads';
import { detectCommandTrigger, buildMentionOptions } from '../composer/composer-skills';
import { emptyDirector, renderDirector, noopSend } from './agent-panel-harness';
import { expect, it } from 'vitest';
import { namedTask, resolveTask } from '../collaboration/names';

const deepseek = {
  id: 'builtin:ds/chat',
  label: '我的账号 / DeepSeek Chat',
  names: ['DeepSeek', 'DeepSeek Chat'],
};
const codex = { id: 'codex', label: 'Codex', names: ['Codex'] };
it('点名只认直接分派或开头的 @，讨论、否定、引用、建议和普通发送都不委派', () => {
  for (const text of [
    '写剧本',
    '我想让 DeepSeek 写剧本',
    'DeepSeek 和 Codex 哪个适合写剧本？',
    '别让 DeepSeek 写剧本',
    '> 让 DeepSeek 写剧本',
    '让 DeepSeek 写剧本合适吗？',
    '让 DeepSeek 写剧本这句话是什么意思',
    '让 DeepSeek 写剧本，我打个比方',
    '让 DeepSeek 写剧本只是举例',
    '让 DeepSeek 写剧本的时候你在做什么呢',
    '让 DeepSeek 写剧本还是让 Codex 写代码',
    '让 DeepSeek 和 Codex 比一比',
    '让 DeepSeek 不要写剧本',
    '让角色说再见',
    '让 Codex 写代码还是让 DeepSeek 写？',
  ]) {
    expect(namedTask(text, [deepseek, codex]), text).toBeUndefined();
  }
  expect(namedTask('@DeepSeek Chat', [deepseek, codex])).toMatchObject({
    task: '',
    target: deepseek,
  });
  expect(namedTask('让 DeepSeek 写剧本', [deepseek, codex])).toMatchObject({
    task: '写剧本',
    target: deepseek,
  });
  expect(namedTask('让 DeepSeek 把这段改成旁白', [deepseek, codex])?.target).toBe(deepseek);
  expect(namedTask('请让codex写动画代码', [deepseek, codex])).toMatchObject({
    task: '写动画代码',
    target: codex,
  });
  expect(namedTask('@DeepSeek Chat 帮我整理第一幕', [deepseek, codex])).toMatchObject({
    task: '帮我整理第一幕',
    target: deepseek,
  });
});
it('同名或未配置的目标不给别的模型，已指定的精确型号优先', () => {
  const other = {
    id: 'builtin:other/model',
    label: '第二账号 / DeepSeek R1',
    names: ['DeepSeek', 'DeepSeek R1'],
  };
  expect(namedTask('让 DeepSeek 写剧本', [deepseek, other])?.target).toBeUndefined();
  expect(namedTask('让 DeepSeek R1 写剧本', [deepseek, other])?.target).toBe(other);
  expect(namedTask('让 DeepSeek 写剧本', [codex])).toMatchObject({
    task: '写剧本',
    name: 'DeepSeek',
  });
  expect(resolveTask('DeepSeek', [codex])).toEqual([]);
});

it('主对话一行展示协作进度和独立停止，正文只在协作对话出现', () => {
  const snapshot = emptyDirector();
  const task = {
    id: 'child',
    label: '编剧',
    task: '写一段开场',
    anchor: null,
    result: '',
  };
  const render = (status: 'running' | 'completed') =>
    renderDirector({
      ...snapshot,
      session: {
        ...snapshot.session,
        assistantTasks: [{ ...task, status, result: status === 'completed' ? '**火车进站**' : '' }],
      },
    });
  expect(render('running')).toContain('停止协作');
  expect(render('running')).not.toContain('停止生成');
  expect(render('completed')).toContain('查看协作 · 编剧 · 已完成 · 写一段开场');
  expect(render('completed')).not.toContain('火车进站');
  expect(render('completed')).not.toContain('启动智能体');
  expect(render('completed')).not.toContain('停止协作');
});

it('中文句内 @ 沿用引用菜单，选择后按具体账号分派，只拆分指定给导演的部分', () => {
  const targets = [deepseek, { ...deepseek, id: 'builtin:other/chat' }, codex];
  expect(detectCommandTrigger('让@de', 4)).toMatchObject({
    mode: 'mention',
    query: 'de',
    start: 1,
    end: 4,
  });
  expect(detectCommandTrigger('abc@de', 6)).toBeNull();
  const options = buildMentionOptions(emptyDirector().view, 'dee', targets);
  expect(options.map((o) => o.key)).toEqual(['model:builtin:ds/chat', 'model:builtin:other/chat']);
  const model = { id: 'builtin:other/chat', at: 2, label: 'DeepSeek Chat' };
  const text = '让 @DeepSeek Chat 写一段练琴独白，你继续做手部特写。';
  expect(namedTask(text, targets, model)).toMatchObject({
    target: targets[1],
    task: '写一段练琴独白',
    directorTask: '继续做手部特写。',
  });
  expect(namedTask(text, [deepseek], model)?.target).toBeUndefined();
  expect(namedTask('让 DeepSeek 写剧本，你负责做片头', [deepseek])).toMatchObject({
    task: '写剧本',
    directorTask: '负责做片头',
  });
  expect(namedTask('让 DeepSeek 写一段「开场独白」，你继续画分镜', [deepseek])).toMatchObject({
    task: '写一段「开场独白」',
    directorTask: '继续画分镜',
  });
  expect(namedTask('让 DeepSeek 写旁白“好，你继续”，再补一句', [deepseek])).toMatchObject({
    task: '写旁白“好，你继续”，再补一句',
  });
  expect(
    namedTask('请审稿 @DeepSeek Chat', [deepseek], { ...model, id: deepseek.id, at: 4 }),
  ).toMatchObject({ task: '请审稿' });
});

it('多轮追问只占一行，回复可复制带回，旧记录只读', () => {
  const first: Turn = {
    id: 'a',
    threadId: 'a',
    target: 'codex',
    status: 'completed',
    task: '写开场',
    result: '**火车进站**',
    label: 'Codex',
    anchor: null,
  };
  const legacy: Turn = {
    id: 'old',
    status: 'completed',
    task: '老任务',
    result: '老结果',
    label: '编剧',
    anchor: null,
  };
  const latest: Turn = { ...first, id: 'b', task: '请再短一点', result: '进站了。' };
  const threads = groupThreads([first, legacy, latest]);
  const rows = withAssistants([], [], threads);
  expect(rows.map((r) => r.id)).toEqual(['a', 'old']);
  const render = (id: string) => {
    const thread = threads.get(id);
    if (!thread) throw Error(id);
    return renderToStaticMarkup(
      createElement(AssistantThread, {
        thread,
        snapshot: emptyDirector(),
        send: noopSend,
        close: () => {},
        stop: () => {},
        onOpenLink: () => {},
      }),
    );
  };
  const html = render('a');
  expect(html).toContain('<strong>火车进站</strong>');
  expect(html).toContain('请再短一点');
  expect(html).toContain('进站了。');
  expect(html).toContain('发送追问');
  expect(html).toContain('复制回复内容');
  expect(html).toContain('带回导演');
  expect(render('old')).toContain('老结果');
  expect(render('old')).not.toContain('发送追问');
});
